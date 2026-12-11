/**
 * Dynamic, deterministic 3D collision-free motion planner for ATLAS-6R.
 *
 * Pure ES module (no Node-only imports) so it runs identically in both the
 * headless CLI evaluator and the browser 3D dashboard.
 */

const DEFAULT_JOINT_LIMITS = [
  [-2.967, 2.967],
  [-1.745, 2.094],
  [-2.269, 2.094],
  [-3.142, 3.142],
  [-2.094, 2.094],
  [-3.142, 3.142],
];

const DEFAULT_JOINT_SPEEDS = [2.2, 2.0, 2.4, 3.2, 3.2, 4.0];

/**
 * Deterministic 32-bit PRNG (Mulberry32) so fallback RRT-Connect is 100% repeatable.
 */
function createRng(seed = 1337) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Estimate joint-space travel time (seconds) between two 6-DOF configurations.
 */
export function jointTravelTime(a, b, jointSpeeds = DEFAULT_JOINT_SPEEDS) {
  let maxTime = 0;
  for (let i = 0; i < 6; i++) {
    const dt = Math.abs(a[i] - b[i]) / (jointSpeeds[i] || 2.0);
    if (dt > maxTime) maxTime = dt;
  }
  return maxTime + 0.15;
}

export function jointDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < 6; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function getJointLimitsAndSpeeds(tools) {
  const spec = typeof tools.getRobotSpec === 'function' ? tools.getRobotSpec() : null;
  if (spec?.joints?.length === 6) {
    return {
      limits: spec.joints.map((j, idx) => [j.min ?? DEFAULT_JOINT_LIMITS[idx][0], j.max ?? DEFAULT_JOINT_LIMITS[idx][1]]),
      speeds: spec.joints.map((j, idx) => j.maxSpeed ?? DEFAULT_JOINT_SPEEDS[idx]),
    };
  }
  return { limits: DEFAULT_JOINT_LIMITS, speeds: DEFAULT_JOINT_SPEEDS };
}

export function isConfigFree(tools, joints, safetyMargin = 0.008) {
  const res = tools.checkCollision(joints, { safetyMargin });
  return Boolean(res.ok && !res.data.colliding);
}

export function isSegmentFree(tools, fromJoints, toJoints, safetyMargin = 0.008) {
  const res = tools.checkCollision({ fromJoints, toJoints }, { safetyMargin });
  return Boolean(res.ok && !res.data.colliding);
}

/**
 * Solve IK for a top-down pose and return all collision-free joint solutions,
 * sorted by travel time from `seedJoints`.
 */
export function solveValidIKSolutions(tools, pose, seedJoints, safetyMargin = 0.008, speeds = DEFAULT_JOINT_SPEEDS) {
  const ik = tools.solveIK(pose, { seedJoints });
  if (!ik.ok) return [];

  const rawCandidates = [];
  if (Array.isArray(ik.data.allSolutions)) {
    for (const sol of ik.data.allSolutions) {
      const q = Array.isArray(sol) ? sol : sol?.joints;
      if (Array.isArray(q) && q.length === 6) rawCandidates.push(q);
    }
  }
  if (Array.isArray(ik.data.joints) && ik.data.joints.length === 6) {
    rawCandidates.push(ik.data.joints);
  }

  // Deduplicate solutions that are nearly identical
  const unique = [];
  for (const q of rawCandidates) {
    if (!unique.some((u) => jointDistance(u, q) < 1e-3)) {
      if (isConfigFree(tools, q, safetyMargin)) {
        unique.push(q);
      }
    }
  }

  unique.sort((a, b) => jointTravelTime(seedJoints, a, speeds) - jointTravelTime(seedJoints, b, speeds));
  return unique;
}

/**
 * Dynamically generate candidate Cartesian waypoints from workspace & obstacle geometry.
 * No hardcoded scenario coordinates.
 */
function buildCandidatePoses(startPos, goalPos, env, yaw) {
  const ws = env.workspace || { xMin: -0.75, xMax: 0.85, yMin: -0.80, yMax: 0.80, zMin: 0.0, zMax: 1.15 };
  const obstacles = env.obstacles || [];
  const poses = [];

  const addPose = (x, y, z, poseYaw = yaw) => {
    const cx = clamp(x, ws.xMin + 0.06, ws.xMax - 0.06);
    const cy = clamp(y, ws.yMin + 0.06, ws.yMax - 0.06);
    const cz = clamp(z, Math.max(0.14, ws.zMin + 0.14), ws.zMax - 0.08);
    const r = Math.hypot(cx, cy);
    if (r >= 0.14 && r <= 0.78) {
      poses.push({ position: [cx, cy, cz], yaw: poseYaw });
    }
  };

  // Compute max obstacle top height
  let maxObsTop = 0.25;
  for (const obs of obstacles) {
    const h = obs.type === 'cylinder' ? (obs.height ?? 0.3) : (obs.size?.[2] ?? 0.3);
    const top = (obs.position?.[2] ?? 0) + h / 2;
    if (top > maxObsTop) maxObsTop = top;
  }

  const midX = (startPos[0] + goalPos[0]) / 2;
  const midY = (startPos[1] + goalPos[1]) / 2;
  const highZ = Math.min(ws.zMax - 0.10, maxObsTop + 0.16);

  // 1. High-clearance overhead & mid-corridor waypoints
  const gapHeights = [0.38, 0.44, 0.50, highZ, Math.min(ws.zMax - 0.10, highZ + 0.12), 0.72];
  for (const z of gapHeights) {
    addPose(startPos[0], startPos[1], z);
    addPose(midX, midY, z);
    addPose(goalPos[0], goalPos[1], z);
  }

  // Detect vertical gaps between stacked obstacles (e.g. lower baffle + overhead duct)
  for (let i = 0; i < obstacles.length; i++) {
    for (let j = i + 1; j < obstacles.length; j++) {
      const a = obstacles[i];
      const b = obstacles[j];
      const ha = a.type === 'cylinder' ? (a.height ?? 0.3) : (a.size?.[2] ?? 0.3);
      const hb = b.type === 'cylinder' ? (b.height ?? 0.3) : (b.size?.[2] ?? 0.3);
      const aTop = (a.position?.[2] ?? 0) + ha / 2;
      const aBot = (a.position?.[2] ?? 0) - ha / 2;
      const bTop = (b.position?.[2] ?? 0) + hb / 2;
      const bBot = (b.position?.[2] ?? 0) - hb / 2;
      if (bBot > aTop + 0.14) {
        const zMid = (aTop + bBot) / 2;
        addPose((a.position[0] + b.position[0]) / 2, (a.position[1] + b.position[1]) / 2, zMid);
      } else if (aBot > bTop + 0.14) {
        const zMid = (bTop + aBot) / 2;
        addPose((a.position[0] + b.position[0]) / 2, (a.position[1] + b.position[1]) / 2, zMid);
      }
    }
  }

  // 2. Radial & lateral detours around each obstacle
  const baseHeights = [
    Math.max(startPos[2], goalPos[2], 0.24),
    0.36,
    0.50,
    highZ,
  ];

  for (const obs of obstacles) {
    const ox = obs.position?.[0] ?? 0.4;
    const oy = obs.position?.[1] ?? 0.0;
    const rObs = Math.hypot(ox, oy);
    const ux = rObs > 1e-4 ? ox / rObs : 1;
    const uy = rObs > 1e-4 ? oy / rObs : 0;

    const halfX = obs.type === 'cylinder' ? (obs.radius ?? 0.08) : (obs.size?.[0] ?? 0.16) / 2;
    const halfY = obs.type === 'cylinder' ? (obs.radius ?? 0.08) : (obs.size?.[1] ?? 0.16) / 2;
    const obsRadius = Math.hypot(halfX, halfY);
    const clearance = obsRadius + 0.14;

    for (const z of baseHeights) {
      // Inner detour (closer to base) and outer detour (further from base)
      addPose(ox - ux * clearance, oy - uy * clearance, z);
      addPose(ox + ux * clearance, oy + uy * clearance, z);
      // Lateral detours perpendicular to radial vector
      addPose(ox - uy * clearance, oy + ux * clearance, z);
      addPose(ox + uy * clearance, oy - ux * clearance, z);
      // Combined outer/inner arc near start/goal Y
      addPose(ox + ux * (clearance + 0.05), startPos[1] * 0.5, z);
      addPose(ox + ux * (clearance + 0.05), goalPos[1] * 0.5, z);
    }
  }

  // 3. Polar arc waypoints around the robot base at safe radii
  const radii = [0.24, 0.38, 0.52, 0.66];
  const angles = [-1.2, -0.6, 0.0, 0.6, 1.2];
  for (const r of radii) {
    for (const ang of angles) {
      addPose(r * Math.cos(ang), r * Math.sin(ang), 0.34);
      addPose(r * Math.cos(ang), r * Math.sin(ang), 0.60);
    }
  }

  return poses;
}

/**
 * Lazy-edge Dijkstra over collision-free IK nodes, minimizing joint travel time.
 */
function planVisibilityDijkstra(tools, startJoints, goalSolutions, candidatePoses, safetyMargin, speeds) {
  // Fast path: direct segment to best goal IK solution
  for (const goalQ of goalSolutions) {
    if (isSegmentFree(tools, startJoints, goalQ, safetyMargin)) {
      return [startJoints, goalQ];
    }
  }

  // Build node list: [start, ...goalSolutions, ...intermediateNodes]
  const nodes = [startJoints];
  const goalIndices = new Set();
  for (const gq of goalSolutions) {
    goalIndices.add(nodes.length);
    nodes.push(gq);
  }

  for (const pose of candidatePoses) {
    const sols = solveValidIKSolutions(tools, pose, startJoints, safetyMargin, speeds);
    for (const q of sols) {
      if (!nodes.some((n) => jointDistance(n, q) < 0.08)) {
        nodes.push(q);
      }
    }
  }

  const n = nodes.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const visited = new Uint8Array(n);
  dist[0] = 0;

  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      if (!visited[i] && dist[i] < bestD) {
        bestD = dist[i];
        u = i;
      }
    }
    if (u === -1 || !Number.isFinite(bestD)) break;

    if (goalIndices.has(u)) {
      const path = [];
      let cur = u;
      while (cur !== -1) {
        path.push(nodes[cur]);
        cur = prev[cur];
      }
      path.reverse();
      return path;
    }

    visited[u] = 1;

    // Sort unvisited neighbors by optimistic travel time so we check promising edges first
    const neighbors = [];
    for (let v = 0; v < n; v++) {
      if (visited[v]) continue;
      const w = jointTravelTime(nodes[u], nodes[v], speeds);
      if (dist[u] + w < dist[v]) {
        neighbors.push({ v, w });
      }
    }
    neighbors.sort((a, b) => a.w - b.w);

    for (const { v, w } of neighbors) {
      if (dist[u] + w >= dist[v]) continue;
      if (isSegmentFree(tools, nodes[u], nodes[v], safetyMargin)) {
        dist[v] = dist[u] + w;
        prev[v] = u;
      }
    }
  }

  return null;
}

/**
 * Deterministic 6D joint-space RRT-Connect fallback for complex unseen obstacle mazes.
 */
function planRRTConnect(tools, startJoints, goalJoints, limits, safetyMargin, maxIters = 280) {
  const rng = createRng(424242);
  const stepSize = 0.45;

  const treeA = [{ q: startJoints, parent: -1 }];
  const treeB = [{ q: goalJoints, parent: -1 }];

  const nearestIdx = (tree, target) => {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < tree.length; i++) {
      const d = jointDistance(tree[i].q, target);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  };

  const steer = (from, to) => {
    const d = jointDistance(from, to);
    if (d <= stepSize) return to.slice();
    const alpha = stepSize / d;
    return from.map((v, i) => v + (to[i] - v) * alpha);
  };

  const extend = (tree, target) => {
    const idx = nearestIdx(tree, target);
    const qNew = steer(tree[idx].q, target);
    if (!isConfigFree(tools, qNew, safetyMargin)) return { status: 'trapped', idx: -1 };
    if (!isSegmentFree(tools, tree[idx].q, qNew, safetyMargin)) return { status: 'trapped', idx: -1 };
    const newIdx = tree.length;
    tree.push({ q: qNew, parent: idx });
    const status = jointDistance(qNew, target) < 1e-3 ? 'reached' : 'advanced';
    return { status, idx: newIdx };
  };

  const connect = (tree, target) => {
    let lastIdx = -1;
    for (let k = 0; k < 25; k++) {
      const res = extend(tree, target);
      if (res.status === 'trapped') return { status: 'trapped', idx: lastIdx };
      lastIdx = res.idx;
      if (res.status === 'reached') return { status: 'reached', idx: lastIdx };
    }
    return { status: 'advanced', idx: lastIdx };
  };

  const extractPath = (tree, idx) => {
    const path = [];
    let cur = idx;
    while (cur !== -1) {
      path.push(tree[cur].q);
      cur = tree[cur].parent;
    }
    path.reverse();
    return path;
  };

  let swapped = false;
  for (let iter = 0; iter < maxIters; iter++) {
    // 15% goal-bias toward other tree root
    const sample = rng() < 0.15
      ? treeB[0].q.slice()
      : limits.map(([lo, hi]) => lo + rng() * (hi - lo));

    const resA = extend(treeA, sample);
    if (resA.status !== 'trapped') {
      const qTarget = treeA[resA.idx].q;
      const resB = connect(treeB, qTarget);
      if (resB.status === 'reached') {
        const pathA = extractPath(treeA, resA.idx);
        const pathB = extractPath(treeB, resB.idx).reverse();
        const full = swapped
          ? [...pathB.reverse(), ...pathA.slice(1).reverse()]
          : [...pathA, ...pathB.slice(1)];
        return full;
      }
    }

    // Swap trees
    const tmp = treeA.splice(0, treeA.length, ...treeB);
    treeB.splice(0, treeB.length, ...tmp);
    swapped = !swapped;
  }

  return null;
}

/**
 * Greedily shortcut unnecessary intermediate waypoints while preserving collision-free segments.
 */
export function shortcutPath(tools, path, safetyMargin = 0.008) {
  if (!path || path.length <= 2) return path;
  const result = [path[0]];
  let i = 0;
  while (i < path.length - 1) {
    let farthest = i + 1;
    for (let j = path.length - 1; j > i + 1; j--) {
      if (isSegmentFree(tools, path[i], path[j], safetyMargin)) {
        farthest = j;
        break;
      }
    }
    result.push(path[farthest]);
    i = farthest;
  }
  return result;
}

/**
 * Plan a collision-free joint-space trajectory from current robot joints to `targetPose`.
 * Tries strict safety margin first, then relaxes margin slightly if workspace is tight.
 */
export function planPathToPose(tools, targetPose, env) {
  const startJoints = tools.getJointPositions().data;
  const startPos = tools.getEndEffectorPose().data.position;
  const { limits, speeds } = getJointLimitsAndSpeeds(tools);

  for (const margin of [0.005, 0.002, 0.0]) {
    const goalSolutions = solveValidIKSolutions(tools, targetPose, startJoints, margin, speeds);
    if (goalSolutions.length === 0) continue;

    // Tier 1: Visibility-graph Dijkstra over dynamically generated waypoints
    const candidatePoses = buildCandidatePoses(startPos, targetPose.position, env, targetPose.yaw ?? 0);
    let path = planVisibilityDijkstra(tools, startJoints, goalSolutions, candidatePoses, margin, speeds);

    // Tier 2: Deterministic RRT-Connect fallback
    if (!path) {
      for (const goalQ of goalSolutions) {
        path = planRRTConnect(tools, startJoints, goalQ, limits, margin);
        if (path) break;
      }
    }

    if (path) {
      return shortcutPath(tools, path, margin);
    }
  }

  throw new Error(`No collision-free path found to [${targetPose.position.map((v) => v.toFixed(3)).join(', ')}]`);
}

/**
 * Execute a joint-space path returned by `planPathToPose`.
 */
export function executeJointPath(tools, path, speedScale = 0.9) {
  for (let i = 1; i < path.length; i++) {
    const res = tools.moveJoints(path[i], { speedScale });
    if (!res.ok) {
      throw new Error(`moveJoints failed at waypoint ${i}: ${res.code} — ${res.message}`);
    }
  }
}
