# Level 3 — Live Prompt-Driven Object Segmentation & Localization

Zero-dependency Node.js (`>= 20`) CPU-only vision pipeline combining **non-blocking async VLM/LLM grounding** with **400+ FPS local segmentation, morphological cleaning, and moment-based spatial geometry**.

## Quick Run (< 1 Minute, Zero Installs)
```bash
# 1. Run unit test (rotated mask geometry), absence/recovery test, and CPU FPS benchmark
node candidate/vision/test_and_benchmark.js

# 2. Run end-to-end synthetic sequence (writes out/tracks.jsonl & out/annotated_preview.html)
node candidate/vision/runner.js --prompt "the red object near the left edge" --video synthetic

# 3. Live frame directory mode (PPM frames) or MP4 video (requires ffmpeg on PATH)
node candidate/vision/runner.js --prompt "the green part" --live path/to/frames
node candidate/vision/runner.js --prompt "the silver wrench" --video path/to/video.mp4
```

## Plugging In a Live VLM/LLM API Key (Zero Code Edits)
Copy `.env.example` to `.env` (never commit `.env`):
```env
VISION_API_URL=https://api.openai.com/v1/chat/completions
VISION_API_KEY=<evaluator-key>
VISION_MODEL=gpt-4o-mini
VISION_API_FORMAT=openai
```
*(Set `VISION_API_FORMAT=gemini` for Gemini REST endpoints.)*

## Files
- `grounder.js` — Non-blocking `VisionGrounder` (OpenAI/Gemini REST + offline mock mode)
- `segmenter_tracker.js` — `process_frame()` with HSV/color segmentation, 3×3 morphological open/close, 4-connected component selection, 2nd-order moment PCA orientation, and teleport rejection
- `runner.js` — Unified CLI for `--video` and `--live` modes
- `test_and_benchmark.js` — Automated geometry, `LOST → REACQUIRING → TRACKING`, and CPU FPS benchmark
- `out/tracks.jsonl` & `out/annotated_preview.html` — Structured output & visual overlay player
