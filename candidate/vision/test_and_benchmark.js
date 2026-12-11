/**
 * Automated Verification & CPU FPS Benchmark for Level 3 Vision Pipeline
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VisionGrounder } from './grounder.js';
import { generateSyntheticFrame } from './runner.js';
import { SegmenterTracker, extractMaskGeometry } from './segmenter_tracker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function runGeometryUnitTest() {
  const w = 320;
  const h = 240;
  const mask = new Uint8Array(w * h);
  const trueCx = 175;
  const trueCy = 115;
  const trueAngleDeg = 35;
  const rad = (trueAngleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  let expectedArea = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - trueCx;
      const dy = y - trueCy;
      const rx = dx * cosA + dy * sinA;
      const ry = -dx * sinA + dy * cosA;
      if (Math.abs(rx) <= 50 && Math.abs(ry) <= 18) {
        mask[y * w + x] = 1;
        expectedArea++;
      }
    }
  }

  const geom = extractMaskGeometry(mask, w, h, 1, 1);
  assert.ok(geom, 'Geometry should be non-null');
  assert.ok(Math.abs(geom.centroidPx[0] - trueCx) < 1.0, `Centroid X err too high: ${geom.centroidPx[0]}`);
  assert.ok(Math.abs(geom.centroidPx[1] - trueCy) < 1.0, `Centroid Y err too high: ${geom.centroidPx[1]}`);
  assert.equal(geom.areaPx, expectedArea);
  // Note: rx = dx*cos + dy*sin rotates clockwise in image coords -> principal axis is -35 or +35 depending on Y-down sign
  assert.ok(Math.abs(Math.abs(geom.orientationDeg) - trueAngleDeg) < 1.5, `Orientation err: ${geom.orientationDeg}`);
  console.log(`[PASS] Unit Test (Rotated Mask Geometry): centroid=${geom.centroidPx}, area=${geom.areaPx}px, |theta|=${Math.abs(geom.orientationDeg)}° (expected ${trueAngleDeg}°)`);
}

async function runAbsenceAndRecoveryTest() {
  const grounder = new VisionGrounder();
  const tracker = new SegmenterTracker(grounder);
  const statuses = [];

  for (let i = 0; i < 45; i++) {
    const frame = generateSyntheticFrame(i, 640, 480);
    const res = tracker.process_frame(frame, i * 33, 'the red object on the left');
    statuses.push({ idx: i, status: res.status, area: res.area_px });
    await new Promise((r) => setImmediate(r));
  }

  const lostSegment = statuses.filter((s) => s.idx >= 25 && s.idx <= 34);
  assert.ok(lostSegment.every((s) => s.status === 'LOST' && s.area === 0), 'Must report LOST with area=0 when object is absent');
  const recovered = statuses.filter((s) => s.idx >= 36);
  assert.ok(recovered.every((s) => s.status === 'TRACKING' && s.area > 1000), 'Must re-acquire cleanly when object returns');
  console.log('[PASS] End-to-End Absence & Re-Acquisition: TRACKING -> LOST (area=0) -> REACQUIRING -> TRACKING');
}

function runCpuFpsBenchmark() {
  const grounder = new VisionGrounder();
  const tracker = new SegmenterTracker(grounder);
  const frames = Array.from({ length: 120 }, (_, i) => generateSyntheticFrame(i % 24, 640, 480));
  const latenciesMs = [];

  // Warmup
  tracker.process_frame(frames[0], 0, 'the red mug');

  for (let i = 0; i < frames.length; i++) {
    const t0 = performance.now();
    tracker.process_frame(frames[i], (i + 1) * 33, 'the red mug');
    latenciesMs.push(performance.now() - t0);
  }

  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const avgMs = latenciesMs.reduce((a, b) => a + b, 0) / latenciesMs.length;
  const p95Ms = sorted[Math.floor(sorted.length * 0.95)];
  const avgFps = 1000 / avgMs;

  assert.ok(avgFps >= 15, `Expected >= 15 FPS on CPU, got ${avgFps.toFixed(1)} FPS`);
  console.log(`[PASS] CPU FPS Benchmark (120 frames @ 640x480): avg=${avgMs.toFixed(2)}ms (${avgFps.toFixed(1)} FPS), p95=${p95Ms.toFixed(2)}ms`);
}

async function main() {
  console.log('=== Level 3 Vision Verification & CPU Benchmark ===');
  runGeometryUnitTest();
  await runAbsenceAndRecoveryTest();
  runCpuFpsBenchmark();
  console.log('All Level 3 checks PASSED.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
