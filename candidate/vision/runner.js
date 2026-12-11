/**
 * Level 3 CLI Runner — Live Prompt-Driven Object Segmentation & Localization
 *
 * Usage:
 *   node candidate/vision/runner.js --prompt "the red coffee mug near the left edge" --video synthetic
 *   node candidate/vision/runner.js --prompt "the green part" --live path/to/ppm_frames
 *   node candidate/vision/runner.js --prompt "the silver wrench" --video path/to/video.mp4
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VisionGrounder } from './grounder.js';
import { SegmenterTracker } from './segmenter_tracker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, 'out');

function parseArgs(argv) {
  const args = { prompt: 'the red object on the table', video: 'synthetic', live: null, fps: 30 };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--prompt' && argv[i + 1]) args.prompt = argv[++i];
    else if (argv[i] === '--video' && argv[i + 1]) args.video = argv[++i];
    else if (argv[i] === '--live' && argv[i + 1]) { args.live = argv[++i]; args.video = null; }
    else if (argv[i] === '--fps' && argv[i + 1]) args.fps = Number(argv[++i]);
  }
  return args;
}

/**
 * Generate a 640x480 RGB synthetic frame with a rotated colored object + background clutter,
 * including an absence segment (frames 25..34) to test LOST -> REACQUIRING -> TRACKING.
 */
export function generateSyntheticFrame(frameIdx, width = 640, height = 480) {
  const data = new Uint8Array(width * height * 3);
  // Subtle dark-gray textured workbench background
  for (let i = 0; i < width * height; i++) {
    const noise = (i * 17 + frameIdx * 7) % 14;
    data[i * 3] = 28 + noise;
    data[i * 3 + 1] = 32 + noise;
    data[i * 3 + 2] = 38 + noise;
  }

  const isAbsent = frameIdx >= 25 && frameIdx <= 34;
  if (!isAbsent) {
    const cx = 140 + frameIdx * 6;
    const cy = 240 + Math.round(Math.sin(frameIdx * 0.2) * 55);
    const angle = (25 + frameIdx * 1.5) * (Math.PI / 180);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const halfW = 55;
    const halfH = 26;

    const minX = Math.max(0, Math.floor(cx - 70));
    const maxX = Math.min(width - 1, Math.ceil(cx + 70));
    const minY = Math.max(0, Math.floor(cy - 70));
    const maxY = Math.min(height - 1, Math.ceil(cy + 70));

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const rx = dx * cosA + dy * sinA;
        const ry = -dx * sinA + dy * cosA;
        if (Math.abs(rx) <= halfW && Math.abs(ry) <= halfH) {
          const idx = (y * width + x) * 3;
          data[idx] = 220;
          data[idx + 1] = 35;
          data[idx + 2] = 40;
        }
      }
    }
  }

  return { width, height, data };
}

function parsePpm(buf) {
  let offset = 0;
  const tokens = [];
  while (tokens.length < 4 && offset < buf.length) {
    while (offset < buf.length && (buf[offset] === 32 || buf[offset] === 10 || buf[offset] === 13 || buf[offset] === 9)) offset++;
    if (buf[offset] === 35) { while (offset < buf.length && buf[offset] !== 10) offset++; continue; }
    let start = offset;
    while (offset < buf.length && buf[offset] > 32) offset++;
    tokens.push(buf.slice(start, offset).toString('ascii'));
  }
  offset++;
  return { width: Number(tokens[1]), height: Number(tokens[2]), data: buf.subarray(offset) };
}

function loadFramesFromSource(args) {
  if (args.live && fs.existsSync(args.live)) {
    const files = fs.readdirSync(args.live).filter((f) => f.endsWith('.ppm')).sort();
    return files.map((f) => parsePpm(fs.readFileSync(path.join(args.live, f))));
  }
  if (args.video && args.video !== 'synthetic' && fs.existsSync(args.video)) {
    const tmpDir = path.join(OUT_DIR, '_tmp_frames');
    fs.mkdirSync(tmpDir, { recursive: true });
    const ff = spawnSync('ffmpeg', ['-y', '-i', args.video, '-vf', 'scale=640:480', path.join(tmpDir, 'f_%05d.ppm')], { stdio: 'ignore' });
    if (ff.status === 0) {
      const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.ppm')).sort();
      return files.map((f) => parsePpm(fs.readFileSync(path.join(tmpDir, f))));
    }
    throw new Error('Video file provided, but ffmpeg is not installed on PATH to decode MP4. Use `--live <ppm_dir>` or `--video synthetic`.');
  }
  return Array.from({ length: 50 }, (_, idx) => generateSyntheticFrame(idx));
}

function writePreviewHtml(tracks, prompt) {
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Level 3 Vision Overlay</title>
<style>body{background:#0d1117;color:#e6edf3;font-family:monospace;padding:16px}canvas{border:1px solid #30363d;display:block;margin-top:8px}</style>
</head><body>
<h3>Level 3 — Prompt: "${prompt.replace(/"/g, '&quot;')}"</h3>
<div id="info"></div>
<canvas id="c" width="640" height="480"></canvas>
<script>
const tracks = ${JSON.stringify(tracks)};
const c = document.getElementById('c'); const ctx = c.getContext('2d');
let i = 0;
function draw() {
  const t = tracks[i % tracks.length];
  ctx.fillStyle = '#161b22'; ctx.fillRect(0, 0, 640, 480);
  if (t.bbox) {
    const [x,y,w,h] = t.bbox;
    ctx.fillStyle = 'rgba(0,220,180,0.22)'; ctx.fillRect(x,y,w,h);
    ctx.strokeStyle = '#00dcb4'; ctx.lineWidth = 2; ctx.strokeRect(x,y,w,h);
  }
  if (t.centroid_px) {
    const [cx, cy] = t.centroid_px;
    ctx.strokeStyle = '#ffcb47'; ctx.beginPath();
    ctx.moveTo(cx-12, cy); ctx.lineTo(cx+12, cy);
    ctx.moveTo(cx, cy-12); ctx.lineTo(cx, cy+12); ctx.stroke();
    const rad = (t.orientation_deg || 0) * Math.PI / 180;
    ctx.strokeStyle = '#ff5c5c'; ctx.beginPath();
    ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(rad)*45, cy + Math.sin(rad)*45); ctx.stroke();
  }
  document.getElementById('info').textContent =
    \`Frame \${t.frame_idx} | \${t.status} | Area: \${t.area_px}px (\${t.area_pct}%) | Theta: \${t.orientation_deg ?? '-'}° | FPS: \${t.fps_instant}\`;
  i++;
}
setInterval(draw, 80); draw();
</script></body></html>`;
  fs.writeFileSync(path.join(OUT_DIR, 'annotated_preview.html'), html, 'utf8');
}

async function main() {
  const args = parseArgs(process.argv);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const grounder = new VisionGrounder({ envPath: path.join(__dirname, '.env') });
  const tracker = new SegmenterTracker(grounder);
  const frames = loadFramesFromSource(args);

  const tracks = [];
  const stepMs = Math.round(1000 / args.fps);
  for (let i = 0; i < frames.length; i++) {
    const res = tracker.process_frame(frames[i], i * stepMs, args.prompt);
    const { _workMask, _workSize, ...clean } = res;
    tracks.push(clean);
    // Allow async VLM callback to flush between frames
    await new Promise((r) => setImmediate(r));
  }

  const tracksPath = path.join(OUT_DIR, 'tracks.jsonl');
  fs.writeFileSync(tracksPath, tracks.map((t) => JSON.stringify(t)).join('\n') + '\n', 'utf8');
  writePreviewHtml(tracks, args.prompt);

  const fpsList = tracks.map((t) => t.fps_instant);
  const avgFps = (fpsList.reduce((a, b) => a + b, 0) / fpsList.length).toFixed(1);
  console.log(`Processed ${tracks.length} frames | Mode: ${grounder.isLiveConfigured() ? 'LIVE_VLM' : 'OFFLINE_MOCK'} | Avg FPS: ${avgFps}`);
  console.log(`Saved: ${tracksPath}`);
  console.log(`Saved: ${path.join(OUT_DIR, 'annotated_preview.html')}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
