/**
 * Async Plain-English Semantic Grounder (`VisionGrounder`)
 *
 * - Reads `VISION_API_URL`, `VISION_API_KEY`, `VISION_MODEL` from env / `.env`.
 * - Supports OpenAI-compatible (`/chat/completions`) and Gemini REST formats.
 * - Never blocks the high-FPS frame loop: runs asynchronously in the background
 *   and updates the tracker's target prior when ready.
 * - Includes deterministic offline/mock grounding when `VISION_API_KEY` is unset.
 */

import fs from 'node:fs';
import path from 'node:path';

export function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = val;
  }
}

/**
 * Parse a plain-English color/region hint for zero-key offline grounding or fallback.
 */
function inferPromptHint(description) {
  const d = (description || '').toLowerCase();
  let targetHue = null; // [minDeg, maxDeg]
  if (d.includes('red')) targetHue = [335, 25];
  else if (d.includes('green')) targetHue = [85, 160];
  else if (d.includes('blue')) targetHue = [195, 255];
  else if (d.includes('yellow') || d.includes('gold')) targetHue = [40, 75];
  else if (d.includes('orange')) targetHue = [15, 40];
  else if (d.includes('silver') || d.includes('white') || d.includes('gray')) targetHue = 'neutral_bright';

  let regionBias = null;
  if (d.includes('left')) regionBias = 'left';
  else if (d.includes('right')) regionBias = 'right';
  else if (d.includes('center')) regionBias = 'center';

  return { targetHue, regionBias };
}

export class VisionGrounder {
  constructor(options = {}) {
    if (options.envPath) loadDotEnv(options.envPath);
    this.apiUrl = options.apiUrl ?? process.env.VISION_API_URL ?? '';
    this.apiKey = options.apiKey ?? process.env.VISION_API_KEY ?? '';
    this.model = options.model ?? process.env.VISION_MODEL ?? 'gpt-4o-mini';
    this.format = options.format ?? process.env.VISION_API_FORMAT ?? 'openai';
    this.inFlight = false;
    this.lastSyncMs = 0;
    this.lastResult = null;
  }

  isLiveConfigured() {
    return Boolean(this.apiUrl && this.apiKey);
  }

  /**
   * Trigger non-blocking background grounding on a sampled RGB frame.
   * Calls `onResult(grounding)` when finished without stalling the caller.
   */
  triggerAsync(frame, description, timestampMs, onResult) {
    if (this.inFlight) return false;
    this.inFlight = true;

    const run = async () => {
      try {
        const result = this.isLiveConfigured()
          ? await this._callLiveVlm(frame, description)
          : this._offlineMockGround(frame, description);
        this.lastSyncMs = timestampMs;
        this.lastResult = result;
        if (onResult) onResult(result);
      } catch (err) {
        // Never crash frame loop on transient VLM/network errors
        if (onResult) onResult({ ok: false, error: err.message, ...inferPromptHint(description) });
      } finally {
        this.inFlight = false;
      }
    };

    setImmediate(run);
    return true;
  }

  async _callLiveVlm(frame, description) {
    const prompt = [
      `Locate the object described as: "${description}".`,
      'Respond ONLY with strict JSON: {"found": true|false, "bbox_norm": [x, y, w, h], "color_rgb": [r, g, b], "confidence": 0..1}.',
    ].join(' ');

    // Encode tiny PPM/base64 or summary payload (standard OpenAI/Gemini vision JSON)
    const ppmBase64 = Buffer.from(
      `P6\n${frame.width} ${frame.height}\n255\n`
    );
    const fullB64 = Buffer.concat([ppmBase64, Buffer.from(frame.data)]).toString('base64');

    let payload;
    const headers = { 'Content-Type': 'application/json' };
    if (this.format === 'gemini') {
      payload = {
        contents: [{
          parts: [
            { text: prompt },
            { inline_data: { mime_type: 'image/x-portable-pixmap', data: fullB64 } },
          ],
        }],
      };
    } else {
      headers.Authorization = `Bearer ${this.apiKey}`;
      payload = {
        model: this.model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: `data:image/x-portable-pixmap;base64,${fullB64}` } },
          ],
        }],
        max_tokens: 150,
      };
    }

    const res = await fetch(this.apiUrl, { method: 'POST', headers, body: JSON.stringify(payload) });
    if (!res.ok) throw new Error(`VLM HTTP ${res.status}`);
    const data = await res.json();
    const text = this.format === 'gemini'
      ? data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}'
      : data?.choices?.[0]?.message?.content || '{}';

    const match = text.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : '{}');
    return {
      ok: true,
      mode: 'live-vlm',
      found: Boolean(parsed.found),
      bboxNorm: Array.isArray(parsed.bbox_norm) ? parsed.bbox_norm : null,
      targetRgb: Array.isArray(parsed.color_rgb) ? parsed.color_rgb : null,
      confidence: Number(parsed.confidence ?? 0.8),
      ...inferPromptHint(description),
    };
  }

  _offlineMockGround(frame, description) {
    const hint = inferPromptHint(description);
    return {
      ok: true,
      mode: 'offline-mock',
      found: true,
      bboxNorm: null,
      targetRgb: null,
      confidence: 0.9,
      ...hint,
    };
  }
}
