/**
 * PROJECT ATLAS — Candidate Mission Controller (Level 1)
 *
 * Dynamic, deterministic, collision-free pick-and-place controller with
 * multi-branch IK, visibility-graph + RRT-Connect planning, sensor-noise
 * averaging, and gripper-slip recovery.
 */

import {
  executeJointPath,
  isSegmentFree,
  planPathToPose,
  solveValidIKSolutions,
} from '../strategies/motionPlanner.js';

/**
 * Sample an unheld object's pose multiple times (zero sim-time cost) and average
 * to reduce zero-mean sensor noise without introducing any XY bias.
 */
function readObjectPoseRobust(tools, objectId, samples = 5) {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let sSin = 0;
  let sCos = 0;
  let last = null;
  let count = 0;

  for (let i = 0; i < samples; i++) {
    const res = tools.getObjectPose(objectId);
    if (!res.ok) {
      if (i === 0) throw new Error(`getObjectPose(${objectId}) failed: ${res.code} — ${res.message}`);
      break;
    }
    last = res.data;
    sx += last.position[0];
    sy += last.position[1];
    sz += last.position[2];
    sSin += Math.sin(last.yaw ?? 0);
    sCos += Math.cos(last.yaw ?? 0);
    count++;
  }

  return {
    ...last,
    position: [sx / count, sy / count, sz / count],
    yaw: Math.atan2(sSin / count, sCos / count),
  };
}

/**
 * Append FK positions of a joint-space path to the 3D dashboard preview list.
 */
function appendPreviewPoints(tools, previewPoints, jointPath) {
  for (const q of jointPath) {
    const fk = tools.computeFK(q);
    if (fk.ok && fk.data?.tcpPosition) {
      previewPoints.push(fk.data.tcpPosition);
    } else if (fk.ok && fk.data?.endEffectorPose?.position) {
      previewPoints.push(fk.data.endEffectorPose.position);
    }
  }
}

/**
 * Move to a target pose using collision-free planned joint trajectory,
 * preferring a fast direct linear move for short vertical approaches when clear.
 */
function moveSafelyToPose(tools, targetPose, env, previewPoints, { speedScale = 0.85, preferLinear = false } = {}) {
  const currentJoints = tools.getJointPositions().data;
  if (preferLinear) {
    const sols = solveValidIKSolutions(tools, targetPose, currentJoints, 0.004);
    if (sols.length > 0 && isSegmentFree(tools, currentJoints, sols[0], 0.004)) {
      const res = tools.moveToPose(targetPose, { mode: 'linear', speedScale });
      if (res.ok) {
        previewPoints.push(targetPose.position.slice());
        return;
      }
    }
  }

  const path = planPathToPose(tools, targetPose, env);
  appendPreviewPoints(tools, previewPoints, path);
  tools.setPlannedPath(previewPoints);
  executeJointPath(tools, path, speedScale);
}

/**
 * Execute grasp with verification and clean recovery on GRIPPER_SLIP_FAULT or range miss.
 */
function graspWithRecovery(tools, objectId, env, previewPoints, maxAttempts = 5) {
  let attempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attempts = attempt;
    const closeRes = tools.closeGripper();
    const grip = tools.inspectGripper().data;

    if (closeRes.ok && grip.holdingObjectId === objectId) {
      return attempts;
    }

    // Fault recovery: open jaws cleanly, re-sense object pose, re-align, and retry
    const openRes = tools.openGripper();
    if (!openRes.ok) {
      throw new Error(`openGripper during slip recovery failed: ${openRes.code} — ${openRes.message}`);
    }

    const refreshed = readObjectPoseRobust(tools, objectId);
    const curPos = tools.getEndEffectorPose().data.position;
    const dist = Math.hypot(
      refreshed.position[0] - curPos[0],
      refreshed.position[1] - curPos[1],
      refreshed.position[2] - curPos[2],
    );
    if (dist > 5e-4) {
      const graspPose = {
        position: [refreshed.position[0], refreshed.position[1], refreshed.position[2]],
        yaw: refreshed.yaw,
      };
      moveSafelyToPose(tools, graspPose, env, previewPoints, { speedScale: 0.65, preferLinear: true });
    }
  }

  const finalGrip = tools.inspectGripper().data;
  throw new Error(`Failed to grasp ${objectId} after ${attempts} attempts (state=${finalGrip.state}, holding=${finalGrip.holdingObjectId})`);
}

/**
 * @param {ReturnType<import('../../packages/robot-tools/index.js').createRobotTools>} tools
 * @param {{ scenarioId?: string, seed?: number }} [context]
 */
export async function runMission(tools, context = {}) {
  const env = tools.scanEnvironment().data;
  const destination = env.destination;
  const targetId = destination?.targetObjectId || env.objects?.[0]?.id;

  if (!targetId || !destination) {
    throw new Error('Scenario is missing target object or destination metadata.');
  }

  const previewPoints = [tools.getEndEffectorPose().data.position.slice()];
  const obj = readObjectPoseRobust(tools, targetId);
  const objHeight = obj.size?.[2] ?? 0.08;
  const wsZMax = env.workspace?.zMax ?? 1.15;

  // Hover clearance above pick and place stations (compact 90 mm clearance)
  const hoverOffset = 0.09;
  const pickHoverZ = Math.min(wsZMax - 0.10, obj.position[2] + hoverOffset);
  const placeZ = destination.position?.[2] ?? ((destination.surfaceZ ?? 0.04) + objHeight / 2);
  const placeHoverZ = Math.min(wsZMax - 0.10, placeZ + hoverOffset);

  const prePickPose = {
    position: [obj.position[0], obj.position[1], pickHoverZ],
    yaw: obj.yaw,
  };
  const pickPose = {
    position: [obj.position[0], obj.position[1], obj.position[2]],
    yaw: obj.yaw,
  };

  // 1. Move to pickPose directly if a 1-segment collision-free path exists; else via prePickPose
  const startQ = tools.getJointPositions().data;
  const directPickSols = solveValidIKSolutions(tools, pickPose, startQ, 0.005);
  if (directPickSols.length > 0 && isSegmentFree(tools, startQ, directPickSols[0], 0.005)) {
    previewPoints.push(pickPose.position.slice());
    tools.setPlannedPath(previewPoints);
    const res = tools.moveJoints(directPickSols[0], { speedScale: 1.0 });
    if (!res.ok) throw new Error(`Direct pick move failed: ${res.code} — ${res.message}`);
  } else {
    moveSafelyToPose(tools, prePickPose, env, previewPoints, { speedScale: 1.0 });
    moveSafelyToPose(tools, pickPose, env, previewPoints, { speedScale: 1.0, preferLinear: true });
  }

  // 2. Grasp with slip-fault recovery
  const graspAttempts = graspWithRecovery(tools, targetId, env, previewPoints);

  // 3. Lift vertically while holding object (checkCollision now includes carried box)
  const postPickHover = {
    position: [obj.position[0], obj.position[1], pickHoverZ],
    yaw: obj.yaw,
  };
  moveSafelyToPose(tools, postPickHover, env, previewPoints, { speedScale: 1.0, preferLinear: true });

  // 4. Plan collision-free carry path to Processing Station B
  const placeYaw = destination.yawTolerance != null ? (destination.yaw ?? 0) : obj.yaw;
  const prePlacePose = {
    position: [destination.position[0], destination.position[1], placeHoverZ],
    yaw: placeYaw,
  };
  const placePose = {
    position: [destination.position[0], destination.position[1], placeZ],
    yaw: placeYaw,
  };

  // If postPickHover -> placePose is directly collision-free in 1 segment, skip prePlacePose
  const carriedQ = tools.getJointPositions().data;
  const directPlaceSols = solveValidIKSolutions(tools, placePose, carriedQ, 0.005);
  if (directPlaceSols.length > 0 && isSegmentFree(tools, carriedQ, directPlaceSols[0], 0.005)) {
    previewPoints.push(placePose.position.slice());
    tools.setPlannedPath(previewPoints);
    const res = tools.moveJoints(directPlaceSols[0], { speedScale: 1.0 });
    if (!res.ok) throw new Error(`Direct place move failed: ${res.code} — ${res.message}`);
  } else {
    moveSafelyToPose(tools, prePlacePose, env, previewPoints, { speedScale: 1.0 });
    moveSafelyToPose(tools, placePose, env, previewPoints, { speedScale: 1.0, preferLinear: true });
  }

  // 5. Release safely on Station B
  const releaseRes = tools.openGripper();
  if (!releaseRes.ok) {
    throw new Error(`openGripper at destination failed: ${releaseRes.code} — ${releaseRes.message}`);
  }

  const missionStatus = tools.getMissionStatus().data;
  return {
    controller: 'atlas-6r-dynamic-planner',
    scenarioId: env.scenarioId,
    seed: context.seed ?? env.seed,
    graspAttempts,
    missionStatus,
  };
}

export default runMission;
