'use strict';

/**
 * Voice transcription via Deepgram's prerecorded API.
 *
 * The API key is read from the supplied environment only and is used solely
 * in the Authorization header. When Deepgram is not configured (or cannot
 * produce a transcript), a supplied browser/typed transcript is returned as
 * an explicitly labelled fallback — never passed off as Deepgram output.
 * Errors never contain the key or a raw provider response body.
 */

const DEEPGRAM_LISTEN_URL = 'https://api.deepgram.com/v1/listen';
const DEFAULT_MODEL = 'nova-3';

function clean(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function normalizeMimeType(value) {
  const mimeType = clean(value)?.split(';')[0].trim().toLowerCase();
  if (mimeType && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mimeType)) {
    return mimeType;
  }
  return undefined;
}

function decodeAudio(audioBase64) {
  const raw = clean(audioBase64);
  if (!raw) return { buffer: null, mimeType: undefined };

  let encoded = raw;
  let mimeType;
  const dataUri = raw.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (dataUri) {
    mimeType = normalizeMimeType(dataUri[1]);
    encoded = dataUri[3].trim();
  }

  const compact = encoded.replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 === 1) {
    throw new TypeError('audioBase64 must be valid base64 audio');
  }
  const buffer = Buffer.from(compact, 'base64');
  if (!buffer.length) throw new TypeError('audioBase64 must be valid base64 audio');
  return { buffer, mimeType };
}

function fallbackResult(transcript, reason) {
  return {
    status: 'fallback',
    transcript,
    confidence: null,
    provider: 'browser',
    source: 'browser-transcript',
    label: 'Browser transcript fallback — Deepgram not used',
    fallback: true,
    fallbackReason: reason,
    mock: false,
  };
}

function providerError(response, message) {
  const status = response && Number.isInteger(response.status) ? response.status : null;
  const error = new Error(message || `Deepgram transcription failed${status ? ` (HTTP ${status})` : ''}`);
  error.provider = 'deepgram';
  error.status = status;
  error.code = 'provider_error';
  return error;
}

/**
 * Transcribe base64 audio with Deepgram when DEEPGRAM_API_KEY is configured.
 * Otherwise return the supplied transcript as a labelled browser fallback.
 * A Deepgram failure also falls back to that transcript when one is present.
 */
async function transcribeAudio(input = {}, deps = {}) {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl || deps.fetch || globalThis.fetch;
  const apiKey = clean(env && env.DEEPGRAM_API_KEY);
  const fallbackTranscript = clean(input.transcript);

  if (!apiKey) {
    if (fallbackTranscript) return fallbackResult(fallbackTranscript, 'not_configured');
    throw new Error(
      'Voice transcription setup required: set DEEPGRAM_API_KEY or provide a browser transcript',
    );
  }

  const { buffer, mimeType: dataUriMimeType } = decodeAudio(input.audioBase64);
  if (!buffer) {
    if (fallbackTranscript) return fallbackResult(fallbackTranscript, 'missing_audio');
    throw new TypeError('audioBase64 is required for Deepgram transcription');
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function');
  }

  const model = clean(env.DEEPGRAM_MODEL) || DEFAULT_MODEL;
  const url = new URL(DEEPGRAM_LISTEN_URL);
  url.searchParams.set('model', model);
  url.searchParams.set('smart_format', 'true');

  let response;
  let data = null;
  try {
    response = await fetchImpl(url.toString(), {
      method: 'POST',
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': normalizeMimeType(input.mimeType) || dataUriMimeType || 'application/octet-stream',
      },
      body: buffer,
    });
    if (response && typeof response.json === 'function') {
      try {
        data = await response.json();
      } catch {
        data = null;
      }
    }
  } catch (error) {
    if (fallbackTranscript) return fallbackResult(fallbackTranscript, 'provider_error');
    // Do not rethrow the underlying error: it may embed request details.
    throw providerError(null);
  }

  if (!response || !response.ok) {
    if (fallbackTranscript) return fallbackResult(fallbackTranscript, 'provider_error');
    throw providerError(response);
  }

  const alternative = data?.results?.channels?.[0]?.alternatives?.[0];
  const transcript = clean(alternative && alternative.transcript);
  if (!transcript) {
    if (fallbackTranscript) return fallbackResult(fallbackTranscript, 'empty_transcript');
    if (!alternative) throw providerError(response, 'Deepgram transcription failed (invalid response)');
    return {
      status: 'ok',
      transcript: '',
      confidence: Number.isFinite(alternative.confidence) ? alternative.confidence : null,
      provider: 'deepgram',
      source: 'deepgram',
      label: 'Deepgram',
      model,
      fallback: false,
      mock: false,
      words: Array.isArray(alternative.words) ? alternative.words : [],
    };
  }

  return {
    status: 'ok',
    transcript,
    confidence: Number.isFinite(alternative.confidence) ? alternative.confidence : null,
    provider: 'deepgram',
    source: 'deepgram',
    label: 'Deepgram',
    model,
    fallback: false,
    mock: false,
    words: Array.isArray(alternative.words) ? alternative.words : [],
  };
}

module.exports = { transcribeAudio };
