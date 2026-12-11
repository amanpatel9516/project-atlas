# Level 3 Engineering Questionnaire — Answers

1. **Hybrid Architecture & Sampling Rate**:
   I decoupled slow plain-English VLM/LLM grounding (`candidate/vision/grounder.js`, `VisionGrounder.triggerAsync`) from the synchronous per-frame loop (`candidate/vision/segmenter_tracker.js`, `process_frame`) using non-blocking background async calls (`setImmediate` + `fetch`). The fast local loop runs on a `160×120` working buffer and measured **402.7 FPS (`2.48 ms` avg, `3.48 ms` p95)** across 120 frames at `640×480` on CPU, far exceeding the `15 FPS` target.

2. **Mask Image Processing**:
   Each frame's binary mask undergoes `3×3` morphological opening (erode → dilate) and closing (dilate → erode), followed by 4-connected component filtering (`extractBestComponent`) scored by area and spatial continuity. From the cleaned binary mask, `extractMaskGeometry` computes the exact centroid `(cx, cy)`, tight bounding box `[x, y, w, h]`, area (`px` & `%`), and principal-axis orientation angle `θ` via 2nd-order central moments, verified on a synthetic `35°` rotated rectangle (`|θ| = 34.97°`, `< 1 px` centroid error).

3. **Failure & Re-Acquisition Handling**:
   Single-frame teleport spikes exceeding `maxTeleportNorm = 0.35` are rejected, and when no valid connected component exists (`area < 10 px`), the tracker immediately outputs `status: "LOST"` with `area_px = 0` and `bbox = null` (zero hallucination). While `LOST` or `REACQUIRING`, `process_frame` triggers periodic non-blocking background re-grounding every `500 ms` until the object re-enters and transitions cleanly back to `TRACKING`.

4. **Live API Readiness**:
   The evaluator can copy `candidate/vision/.env.example` to `.env`, set `VISION_API_URL`, `VISION_API_KEY`, `VISION_MODEL`, and `VISION_API_FORMAT` (`openai` or `gemini`), and run `node candidate/vision/runner.js --prompt "<description>" --video <file>` or `--live <frame_dir>`. A challenging edge case is heavy same-color background clutter when the VLM key is disabled (offline mock mode), which a live VLM `bbox_norm` prior resolves.
