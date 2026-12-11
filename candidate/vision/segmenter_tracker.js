/**
 * High-FPS Local Segmenter, Morphological Mask Cleaner & Spatial Geometry Tracker
 *
 * Processes RGB frames (`{ width, height, data: Uint8Array }`) on CPU at > 60 FPS:
 *   - Asynchronous VLM/prompt prior integration (never blocks frame loop)
 *   - HSV/color-distance thresholding -> morphological open/close -> connected-component selection
 *   - Exact spatial geometry from cleaned binary mask: centroid, tight bbox, PCA orientation, area
 *   - Temporal teleport rejection and clean TRACKING -> LOST -> REACQUIRING -> TRACKING state machine
 */

function rgbToHsvDeg(r, g, b) {
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const max = Math.max(rf, gf, bf);
  const min = Math.min(rf, gf, bf);
  const d = max - min;
  let h = 0;
  if (d > 1e-5) {
    if (max === rf) h = ((gf - bf) / d) % 6;
    else if (max === gf) h = (bf - rf) / d + 2;
    else h = (rf - gf) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max > 1e-5 ? d / max : 0;
  return { h, s, v: max };
}

function hueInRange(h, [lo, hi]) {
  if (lo <= hi) return h >= lo && h <= hi;
  return h >= lo || h <= hi; // wraps around 360 (e.g. red [335, 25])
}

/**
 * 3x3 binary erosion / dilation for morphological open & close.
 */
function morphOp(mask, w, h, isDilation) {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      let acc = isDilation ? 0 : 1;
      for (let dy = -1; dy <= 1; dy++) {
        const r = (y + dy) * w;
        for (let dx = -1; dx <= 1; dx++) {
          const val = mask[r + x + dx];
          if (isDilation) {
            if (val) { acc = 1; break; }
          } else {
            if (!val) { acc = 0; break; }
          }
        }
        if ((isDilation && acc) || (!isDilation && !acc)) break;
      }
      out[row + x] = acc;
    }
  }
  return out;
}

export function cleanBinaryMask(rawMask, w, h) {
  // Morphological Open (erode -> dilate) removes isolated noise specks;
  // Close (dilate -> erode) fills small interior holes.
  const eroded = morphOp(rawMask, w, h, false);
  const opened = morphOp(eroded, w, h, true);
  const dilated = morphOp(opened, w, h, true);
  return morphOp(dilated, w, h, false);
}

/**
 * Extract 4-connected components from binary mask and select best target component.
 */
function extractBestComponent(mask, w, h, { minAreaPx = 12, prevCentroidNorm = null, regionBias = null } = {}) {
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let best = null;
  let bestScore = -Infinity;

  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || visited[i]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;

    const pixels = [];
    let sx = 0;
    let sy = 0;
    while (head < tail) {
      const idx = queue[head++];
      pixels.push(idx);
      const px = idx % w;
      const py = (idx - px) / w;
      sx += px;
      sy += py;

      if (px > 0 && mask[idx - 1] && !visited[idx - 1]) { visited[idx - 1] = 1; queue[tail++] = idx - 1; }
      if (px + 1 < w && mask[idx + 1] && !visited[idx + 1]) { visited[idx + 1] = 1; queue[tail++] = idx + 1; }
      if (py > 0 && mask[idx - w] && !visited[idx - w]) { visited[idx - w] = 1; queue[tail++] = idx - w; }
      if (py + 1 < h && mask[idx + w] && !visited[idx + w]) { visited[idx + w] = 1; queue[tail++] = idx + w; }
    }

    const area = pixels.length;
    if (area < minAreaPx) continue;

    const cxNorm = sx / area / w;
    const cyNorm = sy / area / h;
    let score = area;
    if (prevCentroidNorm) {
      const d = Math.hypot(cxNorm - prevCentroidNorm[0], cyNorm - prevCentroidNorm[1]);
      score *= Math.max(0.15, 1.5 - d * 2.0);
    } else if (regionBias === 'left') {
      score *= (1.3 - cxNorm);
    } else if (regionBias === 'right') {
      score *= (0.3 + cxNorm);
    }

    if (score > bestScore) {
      bestScore = score;
      best = pixels;
    }
  }

  const outMask = new Uint8Array(w * h);
  if (best) {
    for (const idx of best) outMask[idx] = 1;
  }
  return { mask: outMask, area: best ? best.length : 0 };
}

/**
 * Compute exact spatial geometry directly from a binary mask:
 *   - Centroid (px and normalized)
 *   - Tight axis-aligned bounding box [x, y, w, h]
 *   - Principal-axis orientation angle (deg, [-90, 90]) via 2nd-order central moments
 *   - Area (px and %)
 */
export function extractMaskGeometry(mask, w, h, scaleX = 1, scaleY = 1) {
  let m00 = 0;
  let m10 = 0;
  let m01 = 0;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!mask[row + x]) continue;
      m00++;
      m10 += x;
      m01 += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (m00 === 0) {
    return null;
  }

  const cxWork = m10 / m00;
  const cyWork = m01 / m00;

  // 2nd-order central moments in full-resolution pixel coordinates
  let mu20 = 0;
  let mu02 = 0;
  let mu11 = 0;
  for (let y = minY; y <= maxY; y++) {
    const row = y * w;
    const dy = (y - cyWork) * scaleY;
    for (let x = minX; x <= maxX; x++) {
      if (!mask[row + x]) continue;
      const dx = (x - cxWork) * scaleX;
      mu20 += dx * dx;
      mu02 += dy * dy;
      mu11 += dx * dy;
    }
  }

  const orientationRad = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);
  const orientationDeg = Number(((orientationRad * 180) / Math.PI).toFixed(2));

  const fullW = Math.round(w * scaleX);
  const fullH = Math.round(h * scaleY);
  const areaScale = scaleX * scaleY;
  const areaPx = Math.round(m00 * areaScale);
  const cxPx = Number((cxWork * scaleX).toFixed(2));
  const cyPx = Number((cyWork * scaleY).toFixed(2));

  return {
    centroidPx: [cxPx, cyPx],
    centroidNorm: [Number((cxPx / fullW).toFixed(4)), Number((cyPx / fullH).toFixed(4))],
    bbox: [
      Math.round(minX * scaleX),
      Math.round(minY * scaleY),
      Math.max(1, Math.round((maxX - minX + 1) * scaleX)),
      Math.max(1, Math.round((maxY - minY + 1) * scaleY)),
    ],
    orientationDeg,
    areaPx,
    areaPct: Number(((areaPx / (fullW * fullH)) * 100).toFixed(3)),
  };
}

export class SegmenterTracker {
  constructor(grounder, options = {}) {
    this.grounder = grounder;
    this.workWidth = options.workWidth ?? 160;
    this.workHeight = options.workHeight ?? 120;
    this.reacquireIntervalMs = options.reacquireIntervalMs ?? 500;
    this.maxTeleportNorm = options.maxTeleportNorm ?? 0.35;

    this.prior = null;
    this.status = 'REACQUIRING';
    this.prevCentroidNorm = null;
    this.prevTimestampMs = null;
    this.lostFrames = 0;
    this.lastGroundingReqMs = -Infinity;
    this.frameIdx = 0;
  }

  /**
   * Core frame-processing API:
   *   process_frame(frame, timestampMs, description) -> structured spatial output
   */
  process_frame(frame, timestampMs, description) {
    const t0 = performance.now();
    this.frameIdx += 1;

    // Trigger non-blocking VLM grounding on startup, when LOST/REACQUIRING, or periodically
    const needsGround = !this.prior || (this.status !== 'TRACKING' && timestampMs - this.lastGroundingReqMs >= this.reacquireIntervalMs);
    if (needsGround && this.grounder) {
      this.lastGroundingReqMs = timestampMs;
      this.grounder.triggerAsync(frame, description, timestampMs, (res) => {
        if (res) this.prior = res;
      });
    }

    const w = Math.min(this.workWidth, frame.width);
    const h = Math.min(this.workHeight, frame.height);
    const scaleX = frame.width / w;
    const scaleY = frame.height / h;

    // Build raw binary mask on downscaled working buffer
    const rawMask = new Uint8Array(w * h);
    const targetHue = this.prior?.targetHue ?? [335, 25];
    const targetRgb = this.prior?.targetRgb ?? null;

    for (let y = 0; y < h; y++) {
      const srcY = Math.min(frame.height - 1, Math.floor(y * scaleY));
      for (let x = 0; x < w; x++) {
        const srcX = Math.min(frame.width - 1, Math.floor(x * scaleX));
        const p = (srcY * frame.width + srcX) * 3;
        const r = frame.data[p];
        const g = frame.data[p + 1];
        const b = frame.data[p + 2];

        let match = false;
        if (targetRgb) {
          const dist = Math.hypot(r - targetRgb[0], g - targetRgb[1], b - targetRgb[2]);
          match = dist < 75;
        } else if (targetHue === 'neutral_bright') {
          const { s, v } = rgbToHsvDeg(r, g, b);
          match = s < 0.25 && v > 0.62;
        } else {
          const { h: hue, s, v } = rgbToHsvDeg(r, g, b);
          match = s > 0.35 && v > 0.22 && hueInRange(hue, targetHue);
        }

        if (match) rawMask[y * w + x] = 1;
      }
    }

    const cleaned = cleanBinaryMask(rawMask, w, h);
    const { mask: compMask, area } = extractBestComponent(cleaned, w, h, {
      minAreaPx: 10,
      prevCentroidNorm: this.status === 'TRACKING' ? this.prevCentroidNorm : null,
      regionBias: this.prior?.regionBias ?? null,
    });

    const geom = area > 0 ? extractMaskGeometry(compMask, w, h, scaleX, scaleY) : null;

    // Temporal teleport rejection + state machine
    let velocityPxS = [0, 0];
    let accepted = geom;
    if (geom && this.status === 'TRACKING' && this.prevCentroidNorm) {
      const jump = Math.hypot(geom.centroidNorm[0] - this.prevCentroidNorm[0], geom.centroidNorm[1] - this.prevCentroidNorm[1]);
      if (jump > this.maxTeleportNorm) {
        accepted = null; // Reject impossible single-frame teleport spike
      }
    }

    if (accepted) {
      if (this.prevCentroidNorm && this.prevTimestampMs !== null && timestampMs > this.prevTimestampMs) {
        const dt = (timestampMs - this.prevTimestampMs) / 1000;
        velocityPxS = [
          Number((((accepted.centroidNorm[0] - this.prevCentroidNorm[0]) * frame.width) / dt).toFixed(1)),
          Number((((accepted.centroidNorm[1] - this.prevCentroidNorm[1]) * frame.height) / dt).toFixed(1)),
        ];
      }
      this.status = this.status === 'LOST' ? 'REACQUIRING' : 'TRACKING';
      if (this.status === 'REACQUIRING' && this.lostFrames === 0) this.status = 'TRACKING';
      this.lostFrames = 0;
      this.prevCentroidNorm = accepted.centroidNorm;
      this.prevTimestampMs = timestampMs;
    } else {
      this.lostFrames += 1;
      this.status = 'LOST';
      this.prevCentroidNorm = null;
    }

    const elapsedMs = Math.max(0.05, performance.now() - t0);
    const fpsInstant = Number((1000 / elapsedMs).toFixed(1));
    const vlmSyncAgeMs = this.grounder?.lastSyncMs ? Math.max(0, timestampMs - this.grounder.lastSyncMs) : 0;

    return {
      frame_idx: this.frameIdx,
      timestamp_ms: timestampMs,
      status: this.status,
      centroid_px: accepted ? accepted.centroidPx : null,
      centroid_norm: accepted ? accepted.centroidNorm : null,
      bbox: accepted ? accepted.bbox : null,
      orientation_deg: accepted ? accepted.orientationDeg : null,
      area_px: accepted ? accepted.areaPx : 0,
      area_pct: accepted ? accepted.areaPct : 0,
      velocity_px_s: velocityPxS,
      fps_instant: fpsInstant,
      vlm_sync_age_ms: vlmSyncAgeMs,
      _workMask: compMask,
      _workSize: [w, h],
    };
  }
}
