'use strict';

/**
 * Runware image/video generation adapter.
 *
 * Configuration (environment only):
 *   RUNWARE_API_KEY       — enables the real API; never returned/logged.
 *   RUNWARE_IMAGE_MODEL   — image model id (default: Runware router `auto`).
 *   RUNWARE_VIDEO_MODEL   — video model id (default: Runware router `auto`).
 *
 * Real calls POST a one-task array to https://api.runware.ai/v1 with a
 * Bearer key: { taskType: 'imageInference' | 'videoInference', taskUUID,
 * model, positivePrompt, width, height, ... } and read data[0].imageURL /
 * data[0].videoURL. Without a key — or when the provider errors — the
 * result is an explicitly labelled fallback: deterministic GENESIS SVG
 * artwork for images, and for video a poster SVG with `url: null` (no
 * video is invented and passed off as generated).
 */

const crypto = require('node:crypto');
const scale = require('./scale');

const RUNWARE_API_URL = 'https://api.runware.ai/v1';
const DEFAULT_IMAGE_MODEL = 'auto';
const DEFAULT_VIDEO_MODEL = 'auto';

function clean(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function clampDimension(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.max(parsed, 256), 2048);
}

/** Secret-free config status. Model ids are routing labels, not secrets. */
function runwareStatus(env = process.env) {
  const source = env || {};
  const apiKeyConfigured = Boolean(clean(source.RUNWARE_API_KEY));
  const imageModel = clean(source.RUNWARE_IMAGE_MODEL) || DEFAULT_IMAGE_MODEL;
  const videoModel = clean(source.RUNWARE_VIDEO_MODEL) || DEFAULT_VIDEO_MODEL;
  return {
    configured: apiKeyConfigured,
    apiKeyConfigured,
    mode: apiKeyConfigured ? 'api' : 'fallback',
    image: {
      configured: apiKeyConfigured,
      model: imageModel,
      modelConfigured: Boolean(clean(source.RUNWARE_IMAGE_MODEL)),
      defaultModel: DEFAULT_IMAGE_MODEL,
    },
    video: {
      configured: apiKeyConfigured,
      model: videoModel,
      modelConfigured: Boolean(clean(source.RUNWARE_VIDEO_MODEL)),
      defaultModel: DEFAULT_VIDEO_MODEL,
    },
    envNames: ['RUNWARE_API_KEY', 'RUNWARE_IMAGE_MODEL', 'RUNWARE_VIDEO_MODEL'],
    missing: apiKeyConfigured ? [] : ['RUNWARE_API_KEY'],
    fallback: 'Labelled GENESIS SVG artwork for images; poster-only (no video) for video',
    label: apiKeyConfigured
      ? 'Runware configured — image/video generation via api.runware.ai'
      : 'Setup required: configure RUNWARE_API_KEY — labelled fallback artwork only, no provider generation',
  };
}

function fallbackResult(kind, prompt, reason) {
  const art = scale.generateImage(prompt);
  if (kind === 'video') {
    return {
      status: 'fallback',
      type: 'video',
      prompt,
      url: null,
      videoUrl: null,
      posterUrl: art.url,
      provider: 'genesis-svg-fallback',
      fallback: true,
      fallbackReason: reason,
      mock: false,
      label: 'Fallback poster only — no video was generated. Set RUNWARE_API_KEY (and RUNWARE_VIDEO_MODEL) for Runware video generation.',
    };
  }
  return {
    status: 'fallback',
    type: 'image',
    prompt,
    url: art.url,
    imageUrl: art.url,
    provider: 'genesis-svg-fallback',
    fallback: true,
    fallbackReason: reason,
    mock: false,
    label: 'GENESIS SVG fallback artwork — set RUNWARE_API_KEY (and RUNWARE_IMAGE_MODEL) for Runware image generation.',
  };
}

function providerError(response) {
  const status = response && Number.isInteger(response.status) ? response.status : null;
  const error = new Error(`Runware generation failed${status ? ` (HTTP ${status})` : ''}`);
  error.provider = 'runware';
  error.status = status;
  error.code = 'provider_error';
  return error;
}

async function generateMedia(kind, input = {}, deps = {}) {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl || deps.fetch || globalThis.fetch;
  const prompt = clean(input.prompt || input.positivePrompt);
  if (!prompt) throw new TypeError('prompt is required for Runware generation');
  const apiKey = clean(env && env.RUNWARE_API_KEY);
  const model = clean(input.model)
    || clean(kind === 'video' ? env.RUNWARE_VIDEO_MODEL : env.RUNWARE_IMAGE_MODEL)
    || (kind === 'video' ? DEFAULT_VIDEO_MODEL : DEFAULT_IMAGE_MODEL);

  if (!apiKey) {
    if (deps.fallback === false) {
      throw new Error('Runware setup required: set RUNWARE_API_KEY');
    }
    return { ...fallbackResult(kind, prompt, 'not_configured'), model };
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');

  const task = {
    taskType: kind === 'video' ? 'videoInference' : 'imageInference',
    taskUUID: crypto.randomUUID(),
    model,
    positivePrompt: prompt.slice(0, 2000),
    width: clampDimension(input.width, kind === 'video' ? 1280 : 1024),
    height: clampDimension(input.height, kind === 'video' ? 720 : 1024),
    numberResults: 1,
    outputType: 'URL',
    deliveryMethod: 'sync',
  };
  if (kind === 'image') {
    task.outputFormat = clean(input.outputFormat) || 'JPG';
    if (clean(input.negativePrompt)) task.negativePrompt = clean(input.negativePrompt).slice(0, 2000);
  } else {
    const duration = Number(input.duration);
    if (Number.isFinite(duration) && duration > 0) task.duration = Math.min(duration, 60);
    // Image-to-video: pass a starting frame through when the caller has one.
    const frame = clean(input.frameImage || input.inputImage || input.imageUrl);
    if (frame) task.frameImages = [{ inputImage: frame, frame: 'first' }];
  }
  // Caller-supplied provider params may extend the task but never replace
  // its identity, model routing, or credentials.
  if (input.params && typeof input.params === 'object') {
    for (const [key, value] of Object.entries(input.params)) {
      if (!['taskType', 'taskUUID', 'model', 'apiKey'].includes(key)) task[key] = value;
    }
  }

  let response;
  let data = null;
  try {
    response = await fetchImpl(deps.apiUrl || RUNWARE_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([task]),
      signal: AbortSignal.timeout(deps.timeoutMs || (kind === 'video' ? 120_000 : 60_000)),
    });
    if (response && typeof response.json === 'function') {
      try { data = await response.json(); } catch { data = null; }
    }
  } catch {
    if (deps.fallback === false) throw providerError(null);
    return { ...fallbackResult(kind, prompt, 'provider_error'), model };
  }

  const result = data && Array.isArray(data.data) ? data.data[0] : null;
  const url = clean(result && (kind === 'video'
    ? (result.videoURL || result.videoUrl || result.url)
    : (result.imageURL || result.imageUrl || result.url)));
  if (!response || !response.ok || !url) {
    if (deps.fallback === false) throw providerError(response);
    return { ...fallbackResult(kind, prompt, 'provider_error'), model };
  }

  const base = {
    status: 'created',
    type: kind,
    prompt,
    url,
    provider: 'runware',
    model,
    taskUUID: clean(result.taskUUID) || task.taskUUID,
    cost: Number.isFinite(result.cost) ? result.cost : null,
    fallback: false,
    mock: false,
    label: kind === 'video' ? 'Video generated with Runware' : 'Image generated with Runware',
  };
  return kind === 'video'
    ? { ...base, videoUrl: url, posterUrl: clean(result.posterURL || result.posterUrl) || null }
    : { ...base, imageUrl: url, width: task.width, height: task.height };
}

function generateImage(input = {}, deps = {}) {
  return generateMedia('image', input, deps);
}

function generateVideo(input = {}, deps = {}) {
  return generateMedia('video', input, deps);
}

module.exports = {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_VIDEO_MODEL,
  RUNWARE_API_URL,
  configStatus: runwareStatus,
  generateImage,
  generateMedia,
  generateVideo,
  runwareStatus,
  status: runwareStatus,
};
