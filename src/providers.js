'use strict';

/**
 * GENESIS provider adapters.
 *
 * Routing order for every service is deliberate:
 *   1. a configured connector URL (credentials brokered outside GENESIS),
 *   2. the provider's direct API using env-only credentials,
 *   3. an explicitly labelled mock/deterministic fallback.
 *
 * Every adapter accepts dependency injection as its second argument:
 *   { env, config, fetch, timeoutMs, throwOnError }
 * `fetch` may be the global fetch or a test double with the same shape.
 * Provider failures fall back by default, but the result is always marked
 * `mock: true` / `deterministic: true` and `fallback: true`; a failed real
 * WorkOS/Box/Pinecone call is never reported as a successful real operation.
 * Set `throwOnError: true` (or `fallback: false`) to surface failures.
 */

const crypto = require('node:crypto');
const {
  DEFAULT_LLM_MODELS,
  LLM_MODEL_FALLBACKS,
  LLM_PROVIDERS,
  configStatus,
  loadConfig,
  normalizeLlmProvider,
} = require('./config');
const { generateApp } = require('./genesis');

class ProviderError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'ProviderError';
    this.code = options.code || 'provider_error';
    if (options.status) this.status = options.status;
    if (options.data !== undefined) this.data = options.data;
  }
}

const SENSITIVE_KEY = /^(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|authorization)$/i;
const SPEC_KINDS = new Set(['crm', 'planner', 'counter', 'tracker', 'inventory', 'booking']);

function resolveConfig(deps = {}) {
  if (deps.config && deps.config.llm && deps.config.deepgram) return deps.config;
  return loadConfig(deps.env || process.env);
}

function resolveFetch(deps = {}) {
  const fetchImpl = deps.fetch || deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new ProviderError('No fetch implementation available', { code: 'fetch_unavailable' });
  }
  return fetchImpl;
}

function resolveTimeout(deps, config) {
  const candidate = Number(deps.timeoutMs ?? deps.timeout ?? config.timeoutMs);
  if (!Number.isFinite(candidate) || candidate <= 0) return config.timeoutMs;
  return Math.min(Math.max(candidate, 1), 120_000);
}

function shouldThrow(deps = {}) {
  return deps.throwOnError === true || deps.fallback === false;
}

/**
 * Classify a provider HTTP failure into a plain, secret-free reason.
 * Raw provider messages are never surfaced: an invalid-key message can echo
 * a masked fragment of the key. Only the provider's error code (a stable
 * machine label like `insufficient_quota`) is mapped to friendly text.
 */
function classifyProviderError(error) {
  const data = error && error.data;
  const rawCode = [data?.error?.code, data?.error?.status, data?.code, data?.status]
    .filter((value) => value !== undefined && value !== null)
    .join(' ')
    .toLowerCase();
  const rawType = String(data?.error?.type || '').toLowerCase();
  const haystack = `${rawCode} ${rawType}`;
  if (/insufficient_quota|quota|billing|credit|payment|resource_exhausted/.test(haystack)) {
    return { reason: 'out_of_credit', message: 'Provider is out of credit/quota — top up or check billing' };
  }
  if (/invalid_api_key|api_key_invalid|authentication|unauthorized|permission_denied|invalid x-api-key/.test(haystack) || error?.status === 401 || error?.status === 403) {
    return { reason: 'key_rejected', message: 'Provider rejected the API key — check the key is valid and enabled' };
  }
  if (/rate_limit|too_many_requests/.test(haystack) || error?.status === 429) {
    return { reason: 'rate_limited', message: 'Provider rate limit hit — try again shortly' };
  }
  if (/model_not_found|not_found|invalid_model/.test(haystack) || error?.status === 404) {
    return { reason: 'model_unavailable', message: 'Configured model is not available for this key — check GENESIS_LLM_MODEL' };
  }
  if (error?.status >= 500) {
    return { reason: 'provider_down', message: 'Provider returned a server error — try again shortly' };
  }
  return null;
}

function errorInfo(error) {
  if (error instanceof ProviderError) {
    const classified = error.code === 'http_error' ? classifyProviderError(error) : null;
    return {
      code: error.code,
      message: classified ? `${error.message}: ${classified.message}` : error.message,
      ...(classified ? { reason: classified.reason } : {}),
      ...(error.status ? { status: error.status } : {}),
    };
  }
  if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return { code: 'timeout', message: 'Provider request timed out' };
  }
  // Do not echo arbitrary fetch errors: they can contain a connector URL or
  // other deployment detail. Our own ProviderError messages are sanitised.
  return { code: 'provider_error', message: 'Provider request failed' };
}

function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) continue;
    out[key] = sanitize(entry);
  }
  return out;
}

async function fetchWithTimeout(label, url, init, deps, config) {
  const fetchImpl = resolveFetch(deps);
  const timeoutMs = resolveTimeout(deps, config);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;

  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (controller) controller.abort();
      reject(new ProviderError(`${label} request timed out after ${timeoutMs}ms`, { code: 'timeout' }));
    }, timeoutMs);
  });

  try {
    const requestInit = controller ? { ...init, signal: controller.signal } : init;
    return await Promise.race([fetchImpl(url, requestInit), timeout]);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new ProviderError(`${label} request timed out after ${timeoutMs}ms`, { code: 'timeout' });
    }
    throw new ProviderError(`${label} request failed`, { code: 'network_error' });
  } finally {
    clearTimeout(timer);
  }
}

async function readResponseBody(response) {
  if (!response || typeof response !== 'object') return null;
  if (typeof response.text === 'function') {
    const text = await response.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch { return text; }
  }
  if (typeof response.json === 'function') return response.json();
  return null;
}

async function requestJson(label, url, init, deps, config) {
  const response = await fetchWithTimeout(label, url, init, deps, config);
  const data = await readResponseBody(response);
  const status = Number(response && response.status) || (response && response.ok ? 200 : 0);
  const ok = response && typeof response.ok === 'boolean' ? response.ok : status >= 200 && status < 300;
  if (!ok) {
    throw new ProviderError(`${label} request failed (HTTP ${status || 'unknown'})`, {
      code: 'http_error',
      status: status || undefined,
      data: sanitize(data),
    });
  }
  return data;
}

function jsonInit(method, headers, body) {
  return {
    method,
    headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

async function connectorCall(label, operation, url, payload, deps, config) {
  const data = await requestJson(
    `${label} connector`,
    url,
    jsonInit('POST', {}, { ...payload, operation }),
    deps,
    config,
  );
  const body = data && typeof data === 'object' && !Array.isArray(data) ? sanitize(data) : { value: data };
  return {
    ...body,
    provider: `${label}-connector`,
    mock: body.mock === true,
    deterministic: body.deterministic === true,
    mode: 'connector',
  };
}

function hashText(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function deterministicId(prefix, text) {
  return `${prefix}-${hashText(text).slice(0, 16)}`;
}

/* ------------------------------------------------------------------ LLM -- */

function deterministicSpec(prompt) {
  const app = generateApp(prompt);
  return {
    kind: app.kind,
    title: app.title,
    fields: [...app.fields],
    stages: [...app.stages],
    accent: app.accent,
    reminders: app.reminders.map((reminder) => ({ ...reminder })),
    summary: `A private ${app.kindLabel.toLowerCase()} generated from your description.`,
  };
}

function stringList(value, fallback, limit = 12) {
  const list = Array.isArray(value) ? value : [];
  const cleaned = [];
  for (const entry of list) {
    const text = typeof entry === 'string'
      ? entry.trim()
      : String(entry?.name || entry?.label || entry?.title || '').trim();
    if (text && !cleaned.includes(text)) cleaned.push(text.slice(0, 64));
    if (cleaned.length >= limit) break;
  }
  return cleaned.length ? cleaned : [...fallback];
}

function normalizeSpec(raw, prompt) {
  const fallback = deterministicSpec(prompt);
  const candidate = raw && typeof raw === 'object'
    ? (raw.spec && typeof raw.spec === 'object' ? raw.spec : raw)
    : null;
  if (!candidate) throw new ProviderError('LLM returned an invalid app spec', { code: 'invalid_response' });

  const kind = SPEC_KINDS.has(String(candidate.kind || '').toLowerCase())
    ? String(candidate.kind).toLowerCase()
    : fallback.kind;
  const title = String(candidate.title || candidate.name || fallback.title).trim().slice(0, 80) || fallback.title;
  const accent = /^#[0-9a-f]{6}$/i.test(String(candidate.accent || ''))
    ? String(candidate.accent)
    : fallback.accent;
  const reminders = Array.isArray(candidate.reminders)
    ? candidate.reminders.slice(0, 8).map((reminder) => {
      if (typeof reminder === 'string') return { text: reminder.slice(0, 160), cadence: 'once', active: true };
      return {
        text: String(reminder?.text || reminder?.title || 'check in').slice(0, 160),
        cadence: String(reminder?.cadence || 'once').slice(0, 40),
        active: reminder?.active !== false,
      };
    })
    : fallback.reminders;

  return {
    kind,
    title,
    fields: stringList(candidate.fields, fallback.fields),
    stages: stringList(candidate.stages, fallback.stages, 8),
    accent,
    reminders,
    summary: String(candidate.summary || candidate.description || fallback.summary).trim().slice(0, 280),
  };
}

function parseJsonText(text) {
  if (text && typeof text === 'object') return text;
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new ProviderError('LLM returned an invalid app spec', { code: 'invalid_response' });
  }
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    throw new ProviderError('LLM returned an invalid app spec', { code: 'invalid_response' });
  }
}

function llmInstruction(prompt) {
  return [
    'Turn the user description into a GENESIS personal-app spec.',
    'Return JSON only, with exactly these keys: kind, title, fields, stages, accent, reminders, summary.',
    'kind must be one of: crm, planner, counter, tracker, inventory, booking.',
    'fields and stages are short string arrays. accent is a #RRGGBB colour.',
    'reminders is an array of {text, cadence, active}. Do not invent external actions, sending, sharing, or publishing.',
    '',
    `User description: ${prompt}`,
  ].join('\n');
}

async function callLlmApi(provider, prompt, model, config, deps) {
  const instruction = llmInstruction(prompt);

  if (provider === 'openai') {
    const data = await requestJson(
      'OpenAI',
      `${config.llm.baseUrls.openai}/chat/completions`,
      jsonInit('POST', { authorization: `Bearer ${config.llm.apiKeys.openai}` }, {
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'You generate safe, private personal-software specs as JSON.' },
          { role: 'user', content: instruction },
        ],
      }),
      deps,
      config,
    );
    return data?.choices?.[0]?.message?.content;
  }

  if (provider === 'gemini') {
    const data = await requestJson(
      'Gemini',
      `${config.llm.baseUrls.gemini}/models/${encodeURIComponent(model)}:generateContent`,
      jsonInit('POST', { 'x-goog-api-key': config.llm.apiKeys.gemini }, {
        contents: [{ role: 'user', parts: [{ text: instruction }] }],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
      }),
      deps,
      config,
    );
    return (data?.candidates?.[0]?.content?.parts || []).map((part) => part.text || '').join('');
  }

  const data = await requestJson(
    'Anthropic',
    `${config.llm.baseUrls.anthropic}/messages`,
    jsonInit('POST', {
      'x-api-key': config.llm.apiKeys.anthropic,
      'anthropic-version': '2023-06-01',
    }, {
      model,
      max_tokens: 1200,
      temperature: 0.2,
      system: 'You generate safe, private personal-software specs as JSON.',
      messages: [{ role: 'user', content: instruction }],
    }),
    deps,
    config,
  );
  return (data?.content || []).filter((part) => part.type === 'text').map((part) => part.text).join('');
}

function llmFallback(prompt, details = {}) {
  const spec = deterministicSpec(prompt);
  return {
    ...spec,
    spec,
    provider: 'deterministic-fallback',
    model: null,
    mock: true,
    deterministic: true,
    mode: 'deterministic',
    fallback: true,
    ...details,
  };
}

/**
 * Generate a GENESIS app spec from a prompt.
 * Returns the spec fields at top level and under `spec`, plus provider
 * metadata. Routing walks every configured provider (Gemini -> OpenAI ->
 * Anthropic in auto mode; an explicitly requested provider goes first, the
 * rest still follow) so one dead/out-of-credit key never silently drops to
 * the deterministic builder. Every attempt is surfaced in `attempts` with a
 * classified, secret-free error; only when all configured providers fail (or
 * none is configured) is the labelled deterministic fallback returned.
 */
async function llmGenerateSpec(promptOrInput, deps = {}) {
  const input = typeof promptOrInput === 'string' ? { prompt: promptOrInput } : (promptOrInput || {});
  const prompt = String(input.prompt || input.text || input.description || '').trim();
  if (!prompt) throw new TypeError('llmGenerateSpec needs a prompt');

  const config = resolveConfig(deps);
  const requested = normalizeLlmProvider(deps.provider || input.provider || config.llm.requestedProvider);

  if (requested === 'deterministic' || config.llm.provider === 'deterministic') {
    return llmFallback(prompt, { fallbackReason: 'not_configured', attempts: [] });
  }

  const configured = (provider) => Boolean(
    config.llm.apiKeys[provider] || config.llm.connectorUrls[provider],
  );
  const first = requested === 'auto' ? config.llm.provider : requested;
  const order = [first, ...LLM_PROVIDERS.filter((provider) => provider !== first)]
    .filter((provider, index) => index === 0 || configured(provider));

  const attempts = [];
  let lastError = null;

  for (const [index, provider] of order.entries()) {
    // A caller-supplied model name is provider-specific: first candidate only.
    const primaryModel = (index === 0 && (deps.model || input.model))
      || (provider === config.llm.provider ? config.llm.model : DEFAULT_LLM_MODELS[provider]);
    // The generic connector brokers one provider; do not replay it per candidate.
    const connectorUrl = (index === 0 && deps.connectorUrl)
      || config.llm.connectorUrls[provider]
      || (index === 0 ? config.llm.connectorUrls.generic : undefined);
    const apiKey = config.llm.apiKeys[provider];

    if (!connectorUrl && !apiKey) {
      attempts.push({ provider, model: primaryModel, ok: false, error: { code: 'not_configured', message: `${provider} is not configured` } });
      continue;
    }

    const models = connectorUrl
      ? [primaryModel]
      : [primaryModel, ...(LLM_MODEL_FALLBACKS[provider] || []).filter((m) => m !== primaryModel)];
    for (const model of models) {
    try {
      let raw;
      let mode;
      let connectorMock = false;
      let connectorDeterministic = false;
      if (connectorUrl) {
        const data = await connectorCall('llm', 'llm.generate_spec', connectorUrl, {
          prompt,
          provider,
          model,
          instruction: llmInstruction(prompt),
        }, deps, config);
        raw = data.spec || data.output || data.text || data.content || data;
        connectorMock = data.mock === true;
        connectorDeterministic = data.deterministic === true;
        mode = 'connector';
      } else {
        raw = await callLlmApi(provider, prompt, model, config, deps);
        mode = 'api';
      }
      const spec = normalizeSpec(parseJsonText(raw), prompt);
      attempts.push({ provider, model, ok: true, mode });
      return {
        ...spec,
        spec,
        provider: mode === 'connector' ? `${provider}-connector` : provider,
        model,
        mock: connectorMock,
        deterministic: connectorDeterministic,
        mode,
        fallback: false,
        attempts,
        ...(attempts.length > 1
          ? { routedFrom: attempts[0].provider, note: `${attempts[0].provider} failed (${attempts[0].error?.reason || attempts[0].error?.code || 'error'}); ${provider} answered` }
          : {}),
      };
    } catch (error) {
      lastError = error;
      const info = errorInfo(error);
      attempts.push({ provider, model, ok: false, error: info });
      // Only a retired/unavailable model is worth retrying on this provider;
      // credit/key/rate failures move straight to the next provider.
      if (info.reason !== 'model_unavailable') break;
    }
    }
  }

  if (lastError && shouldThrow(deps)) throw lastError;
  const anyConfigured = attempts.some((attempt) => attempt.error?.code !== 'not_configured');
  return llmFallback(prompt, {
    attemptedProvider: first,
    attemptedProviders: attempts.map((attempt) => attempt.provider),
    attempts,
    fallbackReason: anyConfigured ? 'provider_error' : 'not_configured',
    ...(lastError ? { error: errorInfo(lastError) } : {}),
  });
}

/* ------------------------------------------------------------- Deepgram -- */

function audioBytes(input) {
  const audio = input.audio || input.buffer || input.data;
  if (audio !== undefined && audio !== null) {
    if (Buffer.isBuffer(audio)) return audio;
    if (audio instanceof ArrayBuffer) return Buffer.from(audio);
    if (ArrayBuffer.isView(audio)) return Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
    if (typeof audio === 'string') return Buffer.from(audio, 'base64');
  }
  if (input.audioBase64) return Buffer.from(String(input.audioBase64), 'base64');
  return null;
}

function deepgramFallback(input, details = {}) {
  const transcript = String(input.transcript || input.text || '').trim();
  return {
    transcript,
    confidence: transcript ? 0.98 : null,
    provider: 'deepgram-mock',
    mock: true,
    deterministic: true,
    mode: 'mock',
    fallback: true,
    ...(transcript ? {} : { needsTranscript: true }),
    ...details,
  };
}

/**
 * Transcribe audio with Deepgram.
 * Input: { audio|audioBase64|audioUrl|url, contentType, model, language,
 *          transcript } — `transcript` is only used by the labelled mock
 * fallback when no real transcription path is available.
 */
async function transcribeAudio(inputOrAudio = {}, deps = {}) {
  const input = (Buffer.isBuffer(inputOrAudio) || inputOrAudio instanceof ArrayBuffer || ArrayBuffer.isView(inputOrAudio))
    ? { audio: inputOrAudio }
    : (inputOrAudio || {});
  const config = resolveConfig(deps);
  const connectorUrl = deps.connectorUrl || config.deepgram.connectorUrl;
  const bytes = audioBytes(input);
  const audioUrl = input.audioUrl || input.url;
  const model = input.model || deps.model || config.deepgram.model;

  if (!connectorUrl && !config.deepgram.apiKey) {
    return deepgramFallback(input, { fallbackReason: 'not_configured' });
  }
  if (!bytes && !audioUrl) {
    return deepgramFallback(input, { fallbackReason: 'audio_missing' });
  }

  try {
    if (connectorUrl) {
      const data = await connectorCall('deepgram', 'deepgram.transcribe', connectorUrl, {
        audioBase64: bytes ? bytes.toString('base64') : null,
        audioUrl: audioUrl || null,
        contentType: input.contentType || input.mimeType || null,
        model,
        language: input.language || null,
        smart_format: true,
      }, deps, config);
      const alt = data?.results?.channels?.[0]?.alternatives?.[0] || {};
      return {
        transcript: String(data.transcript || alt.transcript || ''),
        confidence: data.confidence ?? alt.confidence ?? null,
        provider: 'deepgram-connector',
        mock: data.mock === true,
        deterministic: data.deterministic === true,
        mode: 'connector',
        fallback: false,
        model,
      };
    }

    const params = new URLSearchParams({ model, smart_format: 'true', punctuate: 'true' });
    if (input.language) params.set('language', input.language);
    const init = audioUrl && !bytes
      ? jsonInit('POST', { authorization: `Token ${config.deepgram.apiKey}` }, { url: audioUrl })
      : {
        method: 'POST',
        headers: {
          authorization: `Token ${config.deepgram.apiKey}`,
          'content-type': input.contentType || input.mimeType || 'application/octet-stream',
          accept: 'application/json',
        },
        body: bytes,
      };
    const data = await requestJson(
      'Deepgram',
      `${config.deepgram.baseUrl}/listen?${params.toString()}`,
      init,
      deps,
      config,
    );
    const alt = data?.results?.channels?.[0]?.alternatives?.[0] || {};
    return {
      transcript: String(alt.transcript || ''),
      confidence: alt.confidence ?? null,
      provider: 'deepgram',
      mock: false,
      deterministic: false,
      mode: 'api',
      fallback: false,
      model,
    };
  } catch (error) {
    if (shouldThrow(deps)) throw error;
    return deepgramFallback(input, { fallbackReason: 'provider_error', error: errorInfo(error) });
  }
}

/* ------------------------------------------------------------- Pinecone -- */

function deterministicEmbedding(text, dimension = 384) {
  const size = Math.min(Math.max(Number(dimension) || 384, 8), 4096);
  const vector = new Array(size).fill(0);
  const tokens = String(text || '').toLowerCase().match(/[a-z0-9]+/g) || ['genesis'];
  for (const token of tokens) {
    const digest = crypto.createHash('sha256').update(token).digest();
    const index = digest.readUInt32BE(0) % size;
    vector[index] += digest[4] % 2 === 0 ? 1 : -1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => Number((value / norm).toFixed(6)));
}

function numericVector(value) {
  if (!Array.isArray(value) || !value.length) return null;
  const vector = value.map(Number);
  return vector.every(Number.isFinite) ? vector : null;
}

function pineconeMetadata(metadata) {
  const out = {};
  for (const [key, value] of Object.entries(sanitize(metadata || {}))) {
    if (value === null || value === undefined) continue;
    if (['string', 'number', 'boolean'].includes(typeof value)) out[key] = value;
    else if (Array.isArray(value)) out[key] = value.map(String);
    else out[key] = JSON.stringify(value);
  }
  return out;
}

function pineconeItems(input) {
  if (Array.isArray(input)) return input;
  if (Array.isArray(input?.vectors)) return input.vectors;
  if (Array.isArray(input?.records)) return input.records;
  if (Array.isArray(input?.items)) return input.items;
  if (input && typeof input === 'object' && Object.keys(input).length) return [input];
  return [];
}

function pineconeHostUrl(host) {
  const value = String(host || '').trim().replace(/\/+$/, '');
  if (!value) return undefined;
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

async function resolvePineconeHost(config, deps) {
  if (config.pinecone.host) return pineconeHostUrl(config.pinecone.host);
  if (!config.pinecone.apiKey) return undefined;
  if (!config.pinecone.index) {
    // Key-only setup: discover an existing index (prefer a genesis* one).
    const list = await requestJson('Pinecone', `${config.pinecone.controlPlaneUrl}/indexes`, {
      method: 'GET',
      headers: { 'Api-Key': config.pinecone.apiKey, 'X-Pinecone-API-Version': '2025-01', accept: 'application/json' },
    }, deps, config);
    const indexes = Array.isArray(list?.indexes) ? list.indexes : [];
    const pick = indexes.find((i) => /^genesis/i.test(i?.name || '')) || indexes[0];
    if (!pick) {
      // Key-only setup with no index yet: create the GENESIS memory index
      // (serverless, dimension matches the deterministic embedding).
      const created = await requestJson('Pinecone', `${config.pinecone.controlPlaneUrl}/indexes`, {
        method: 'POST',
        headers: { 'Api-Key': config.pinecone.apiKey, 'X-Pinecone-API-Version': '2025-01', 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name: 'genesis-memory', dimension: 384, metric: 'cosine', spec: { serverless: { cloud: 'aws', region: 'us-east-1' } } }),
      }, deps, config);
      if (created?.host) return pineconeHostUrl(created.host);
      config = { ...config, pinecone: { ...config.pinecone, index: 'genesis-memory' } };
    } else {
    if (pick.host) return pineconeHostUrl(pick.host);
    config = { ...config, pinecone: { ...config.pinecone, index: pick.name } };
    }
  }
  const data = await requestJson(
    'Pinecone',
    `${config.pinecone.controlPlaneUrl}/indexes/${encodeURIComponent(config.pinecone.index)}`,
    {
      method: 'GET',
      headers: {
        'Api-Key': config.pinecone.apiKey,
        'X-Pinecone-API-Version': '2025-01',
        accept: 'application/json',
      },
    },
    deps,
    config,
  );
  return pineconeHostUrl(data?.host);
}

async function pineconeDimension(host, config, deps, suppliedVector) {
  if (suppliedVector) return suppliedVector.length;
  if (config.pinecone.embeddingDimension) return config.pinecone.embeddingDimension;
  try {
    const stats = await requestJson(
      'Pinecone',
      `${host}/describe_index_stats`,
      {
        method: 'POST',
        headers: {
          'Api-Key': config.pinecone.apiKey,
          'X-Pinecone-API-Version': '2025-01',
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: '{}',
      },
      deps,
      config,
    );
    if (Number(stats?.dimension) > 0) return Number(stats.dimension);
  } catch {
    // The upsert/query below will surface the real provider failure; the
    // deterministic embedding still needs a concrete dimension.
  }
  return 384;
}

function pineconeHeaders(config) {
  return {
    'Api-Key': config.pinecone.apiKey,
    'X-Pinecone-API-Version': '2025-01',
  };
}

/**
 * Upsert vectors (or text records, embedded deterministically when no vector
 * is supplied) into Pinecone. Input: { vectors|records|items, namespace }
 * or a single { id, values|vector, text, metadata } record.
 */
async function pineconeUpsert(input = {}, deps = {}) {
  const items = pineconeItems(input);
  if (!items.length) throw new TypeError('pineconeUpsert needs at least one vector or record');
  const config = resolveConfig(deps);
  const namespace = input.namespace || deps.namespace || config.pinecone.namespace || undefined;
  const ids = items.map((item, index) => String(
    item.id || item._id || deterministicId('genesis', JSON.stringify(item) || String(index)),
  ));
  const connectorUrl = deps.connectorUrl || config.pinecone.connectorUrl;
  const apiConfigured = Boolean(config.pinecone.apiKey);

  if (!connectorUrl && !apiConfigured) {
    return {
      upsertedCount: items.length,
      ids,
      namespace: namespace || null,
      provider: 'pinecone-mock',
      mock: true,
      deterministic: true,
      mode: 'mock',
      fallback: true,
      fallbackReason: 'not_configured',
    };
  }

  try {
    if (connectorUrl) {
      const data = await connectorCall('pinecone', 'pinecone.upsert', connectorUrl, {
        vectors: items,
        namespace: namespace || null,
      }, deps, config);
      return {
        upsertedCount: Number(data.upsertedCount ?? data.upserted_count ?? items.length),
        ids,
        namespace: namespace || null,
        provider: 'pinecone-connector',
        mock: data.mock === true,
        deterministic: data.deterministic === true,
        mode: 'connector',
        fallback: false,
      };
    }

    const host = await resolvePineconeHost(config, deps);
    if (!host) throw new ProviderError('Pinecone index host could not be resolved', { code: 'not_configured' });
    const firstVector = items.map((item) => numericVector(item.values || item.vector || item.embedding)).find(Boolean);
    const dimension = await pineconeDimension(host, config, deps, firstVector);
    let usedDeterministicEmbedding = false;
    const vectors = items.map((item, index) => {
      const supplied = numericVector(item.values || item.vector || item.embedding);
      if (!supplied) usedDeterministicEmbedding = true;
      const text = item.text || item.title || item.name || item.metadata?.text || item.metadata?.title || ids[index];
      return {
        id: ids[index],
        values: supplied || deterministicEmbedding(text, dimension),
        metadata: pineconeMetadata(item.metadata || {}),
      };
    });
    const data = await requestJson(
      'Pinecone',
      `${host}/vectors/upsert`,
      jsonInit('POST', pineconeHeaders(config), {
        vectors,
        ...(namespace ? { namespace } : {}),
      }),
      deps,
      config,
    );
    return {
      upsertedCount: Number(data?.upsertedCount ?? items.length),
      ids,
      namespace: namespace || null,
      provider: 'pinecone',
      mock: false,
      deterministic: usedDeterministicEmbedding,
      ...(usedDeterministicEmbedding ? { embedding: 'deterministic-hash' } : {}),
      mode: 'api',
      fallback: false,
    };
  } catch (error) {
    if (shouldThrow(deps)) throw error;
    return {
      upsertedCount: 0,
      attemptedCount: items.length,
      ids,
      namespace: namespace || null,
      provider: 'pinecone-mock',
      mock: true,
      deterministic: true,
      mode: 'mock',
      fallback: true,
      fallbackReason: 'provider_error',
      error: errorInfo(error),
    };
  }
}

function pineconeMockSearch(query, details = {}) {
  const text = String(query || '').trim();
  const score = text ? 0.72 + (parseInt(hashText(text).slice(0, 4), 16) % 25) / 100 : 0;
  return {
    matches: text ? [{
      id: deterministicId('mock-pinecone', text),
      score: Number(score.toFixed(2)),
      metadata: {
        pattern: 'similar-personal-apps',
        note: 'Similar apps you made: reuse fields, keep data private',
        query: text,
      },
    }] : [],
    provider: 'pinecone-mock',
    mock: true,
    deterministic: true,
    mode: 'mock',
    fallback: true,
    ...details,
  };
}

/**
 * Search Pinecone by vector or text. Text without a vector uses a labelled
 * deterministic hash embedding sized to the index dimension.
 * Input: string | { query|text, vector|values, topK, namespace, filter }.
 */
async function pineconeSearch(input = {}, deps = {}) {
  const request = typeof input === 'string' ? { query: input } : (input || {});
  const query = request.query || request.text || request.kind || request.category || '';
  const suppliedVector = numericVector(request.vector || request.values || request.embedding);
  const topK = Math.min(Math.max(Number(request.topK || request.top_k) || 5, 1), 100);
  const config = resolveConfig(deps);
  const namespace = request.namespace || deps.namespace || config.pinecone.namespace || undefined;
  const connectorUrl = deps.connectorUrl || config.pinecone.connectorUrl;
  const apiConfigured = Boolean(config.pinecone.apiKey);

  if (!connectorUrl && !apiConfigured) {
    return pineconeMockSearch(query, { fallbackReason: 'not_configured' });
  }

  try {
    if (connectorUrl) {
      const data = await connectorCall('pinecone', 'pinecone.search', connectorUrl, {
        query: String(query || ''),
        vector: suppliedVector,
        topK,
        namespace: namespace || null,
        filter: request.filter || null,
      }, deps, config);
      return {
        matches: Array.isArray(data.matches) ? data.matches : [],
        provider: 'pinecone-connector',
        mock: data.mock === true,
        deterministic: data.deterministic === true,
        mode: 'connector',
        fallback: false,
      };
    }

    const host = await resolvePineconeHost(config, deps);
    if (!host) throw new ProviderError('Pinecone index host could not be resolved', { code: 'not_configured' });
    const dimension = await pineconeDimension(host, config, deps, suppliedVector);
    const vector = suppliedVector || deterministicEmbedding(query, dimension);
    const data = await requestJson(
      'Pinecone',
      `${host}/query`,
      jsonInit('POST', pineconeHeaders(config), {
        vector,
        topK,
        includeMetadata: request.includeMetadata !== false,
        ...(namespace ? { namespace } : {}),
        ...(request.filter ? { filter: request.filter } : {}),
      }),
      deps,
      config,
    );
    return {
      matches: (Array.isArray(data?.matches) ? data.matches : []).map((match) => ({
        id: match.id,
        score: match.score,
        metadata: sanitize(match.metadata || {}),
      })),
      provider: 'pinecone',
      mock: false,
      deterministic: !suppliedVector,
      ...(!suppliedVector ? { embedding: 'deterministic-hash' } : {}),
      mode: 'api',
      fallback: false,
    };
  } catch (error) {
    if (shouldThrow(deps)) throw error;
    return pineconeMockSearch(query, { fallbackReason: 'provider_error', error: errorInfo(error) });
  }
}

/* ------------------------------------------------------------------ Box -- */

function boxPayload(input) {
  const request = typeof input === 'string' ? { content: input } : (input || {});
  const rawContent = request.content ?? request.data ?? request.app ?? request.spec ?? request.body ?? '';
  const content = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent, null, 2);
  const name = String(request.name || request.filename || 'genesis-app-spec.json')
    .replace(/[\\/]+/g, '-')
    .trim() || 'genesis-app-spec.json';
  return {
    name,
    content,
    contentType: request.contentType || request.mimeType || 'application/json',
    folderId: request.folderId || request.parentId,
  };
}

const boxTokenCache = { token: null, expiresAt: 0 };
async function boxAccessToken(config, deps) {
  if (config.box.accessToken) return config.box.accessToken;
  if (!(config.box.clientId && config.box.clientSecret && config.box.subjectId)) return undefined;
  if (boxTokenCache.token && Date.now() < boxTokenCache.expiresAt - 60_000) return boxTokenCache.token;
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: config.box.clientId,
    client_secret: config.box.clientSecret,
    box_subject_type: config.box.subjectType || 'enterprise',
    box_subject_id: String(config.box.subjectId),
  });
  const data = await requestJson('Box', config.box.oauthUrl || 'https://api.box.com/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString(),
  }, deps, config);
  if (!data?.access_token) throw new ProviderError('Box token exchange returned no access token', { code: 'invalid_response' });
  boxTokenCache.token = data.access_token;
  boxTokenCache.expiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;
  return boxTokenCache.token;
}
function boxConfigured(config) {
  return Boolean(config.box.accessToken || (config.box.clientId && config.box.clientSecret && config.box.subjectId));
}

async function boxUpload(config, deps, payload, folderId, existingFileId) {
  const form = new FormData();
  form.append('attributes', JSON.stringify({
    name: payload.name,
    ...(existingFileId ? {} : { parent: { id: String(folderId) } }),
  }));
  form.append('file', new Blob([payload.content], { type: payload.contentType }), payload.name);
  const url = existingFileId
    ? `${config.box.uploadBaseUrl}/files/${encodeURIComponent(existingFileId)}/content`
    : `${config.box.uploadBaseUrl}/files/content`;
  return requestJson('Box', url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await boxAccessToken(config, deps)}`,
      accept: 'application/json',
    },
    body: form,
  }, deps, config);
}

/**
 * Save a GENESIS spec/document to Box.
 * Input: { name, content|data|app|spec, folderId, contentType }.
 * A name conflict uploads a new version of the existing Box file.
 */
async function boxSave(input = {}, deps = {}) {
  const payload = boxPayload(input);
  const config = resolveConfig(deps);
  const folderId = payload.folderId || config.box.folderId;
  const connectorUrl = deps.connectorUrl || config.box.connectorUrl;

  if (!connectorUrl && !boxConfigured(config)) {
    return {
      saved: true,
      fileId: deterministicId('mock-box', `${payload.name}\n${payload.content}`),
      name: payload.name,
      provider: 'box-mock',
      mock: true,
      deterministic: true,
      mode: 'mock',
      fallback: true,
      fallbackReason: 'not_configured',
    };
  }

  try {
    if (connectorUrl) {
      const data = await connectorCall('box', 'box.save', connectorUrl, {
        name: payload.name,
        content: payload.content,
        contentType: payload.contentType,
        folderId: String(folderId),
      }, deps, config);
      return {
        saved: data.saved !== false,
        fileId: data.fileId || data.id || null,
        name: data.name || payload.name,
        provider: 'box-connector',
        mock: data.mock === true,
        deterministic: data.deterministic === true,
        mode: 'connector',
        fallback: false,
      };
    }

    let data;
    try {
      data = await boxUpload(config, deps, payload, folderId);
    } catch (error) {
      const conflicts = error?.data?.context_info?.conflicts;
      const conflictId = Array.isArray(conflicts) ? conflicts[0]?.id : conflicts?.id;
      if (error?.status !== 409 || !conflictId) throw error;
      data = await boxUpload(config, deps, payload, folderId, conflictId);
    }
    const entry = Array.isArray(data?.entries) ? data.entries[0] : data;
    return {
      saved: true,
      fileId: entry?.id || null,
      name: entry?.name || payload.name,
      size: entry?.size ?? Buffer.byteLength(payload.content),
      provider: 'box',
      mock: false,
      deterministic: false,
      mode: 'api',
      fallback: false,
    };
  } catch (error) {
    if (shouldThrow(deps)) throw error;
    return {
      saved: false,
      fileId: null,
      name: payload.name,
      provider: 'box-mock',
      mock: true,
      deterministic: true,
      mode: 'mock',
      fallback: true,
      fallbackReason: 'provider_error',
      error: errorInfo(error),
    };
  }
}

/* --------------------------------------------------------------- WorkOS -- */

function workosMockAuthUrl(input, details = {}) {
  const params = new URLSearchParams();
  params.set('redirect_uri', input.redirectUri || 'genesis://auth/callback');
  if (input.state) params.set('state', String(input.state));
  return {
    url: `mock://workos/auth?${params.toString()}`,
    provider: 'workos-mock',
    configured: false,
    mock: true,
    deterministic: true,
    mode: 'mock',
    fallback: true,
    ...details,
  };
}

/**
 * Build a WorkOS AuthKit/SSO authorization URL.
 * Input: { redirectUri, state, provider, connectionId, organizationId,
 *          loginHint, screenHint }. Returns { url, mock, mode, ... }.
 */
async function workosAuthUrl(input = {}, deps = {}) {
  const request = input || {};
  const config = resolveConfig(deps);
  const redirectUri = request.redirectUri || request.redirect_uri || config.workos.redirectUri;
  const connectorUrl = deps.connectorUrl || config.workos.connectorUrl;
  let connectorError;

  if (connectorUrl) {
    try {
      const data = await connectorCall('workos', 'workos.auth_url', connectorUrl, {
        redirectUri: redirectUri || null,
        state: request.state || null,
        provider: request.provider || null,
        connectionId: request.connectionId || config.workos.connectionId || null,
        organizationId: request.organizationId || config.workos.organizationId || null,
      }, deps, config);
      const url = data.url || data.authUrl || data.authorizationUrl;
      if (url) {
        return {
          url: String(url),
          provider: 'workos-connector',
          configured: true,
          mock: data.mock === true,
          deterministic: data.deterministic === true,
          mode: 'connector',
          fallback: false,
        };
      }
      connectorError = new ProviderError('WorkOS connector returned no authorization URL', { code: 'invalid_response' });
    } catch (error) {
      if (shouldThrow(deps)) throw error;
      connectorError = error;
    }
  }

  if (!config.workos.clientId || !redirectUri) {
    return workosMockAuthUrl({ ...request, redirectUri }, {
      fallbackReason: connectorError ? 'provider_error' : 'not_configured',
      ...(connectorError ? { error: errorInfo(connectorError) } : {}),
    });
  }

  const url = new URL(`${config.workos.apiBaseUrl}/user_management/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.workos.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  const connectionId = request.connectionId || config.workos.connectionId;
  const organizationId = request.organizationId || config.workos.organizationId;
  if (connectionId) url.searchParams.set('connection_id', connectionId);
  else if (organizationId) url.searchParams.set('organization_id', organizationId);
  else url.searchParams.set('provider', request.provider || 'authkit');
  if (request.state) url.searchParams.set('state', String(request.state));
  if (request.loginHint || request.login_hint) url.searchParams.set('login_hint', request.loginHint || request.login_hint);
  if (request.screenHint || request.screen_hint) url.searchParams.set('screen_hint', request.screenHint || request.screen_hint);

  return {
    url: url.toString(),
    provider: 'workos',
    configured: true,
    mock: false,
    deterministic: false,
    mode: 'api',
    fallback: Boolean(connectorError),
    ...(connectorError ? { fallbackReason: 'connector_error', error: errorInfo(connectorError) } : {}),
  };
}

function decodeJwtPart(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

async function verifyWorkosAccessToken(token, config, deps) {
  if (!config.workos.clientId) {
    throw new ProviderError('WorkOS client is not configured', { code: 'not_configured' });
  }
  const parts = String(token).split('.');
  if (parts.length !== 3) throw new ProviderError('WorkOS access token is invalid', { code: 'invalid_token' });
  let header;
  let payload;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch {
    throw new ProviderError('WorkOS access token is invalid', { code: 'invalid_token' });
  }
  if (header.alg !== 'RS256') {
    throw new ProviderError('WorkOS access token is invalid', { code: 'invalid_token' });
  }

  const nowSeconds = Math.floor((deps.now ? new Date(deps.now).getTime() : Date.now()) / 1000);
  if (payload.exp && nowSeconds >= Number(payload.exp)) {
    throw new ProviderError('WorkOS access token has expired', { code: 'token_expired' });
  }
  if (payload.nbf && nowSeconds < Number(payload.nbf)) {
    throw new ProviderError('WorkOS access token is not active yet', { code: 'invalid_token' });
  }
  if (payload.client_id && payload.client_id !== config.workos.clientId) {
    throw new ProviderError('WorkOS access token was issued for another client', { code: 'invalid_token' });
  }
  const audiences = Array.isArray(payload.aud) ? payload.aud : (payload.aud ? [payload.aud] : []);
  if (audiences.length && !audiences.includes(config.workos.clientId)) {
    throw new ProviderError('WorkOS access token was issued for another client', { code: 'invalid_token' });
  }
  if (payload.iss) {
    const issuer = String(payload.iss).replace(/\/+$/, '');
    const allowed = new Set([
      config.workos.apiBaseUrl.replace(/\/+$/, ''),
      `${config.workos.apiBaseUrl.replace(/\/+$/, '')}/user_management/${config.workos.clientId}`,
      ...(deps.issuer ? [String(deps.issuer).replace(/\/+$/, '')] : []),
    ]);
    if (!allowed.has(issuer)) {
      throw new ProviderError('WorkOS access token issuer is not recognised', { code: 'invalid_token' });
    }
  }

  const jwks = deps.jwks || await requestJson(
    'WorkOS',
    `${config.workos.apiBaseUrl}/sso/jwks/${encodeURIComponent(config.workos.clientId)}`,
    { method: 'GET', headers: { accept: 'application/json' } },
    deps,
    config,
  );
  const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
  const jwk = keys.find((key) => !header.kid || key.kid === header.kid) || (keys.length === 1 ? keys[0] : null);
  if (!jwk) throw new ProviderError('WorkOS signing key was not found', { code: 'invalid_token' });

  let verified = false;
  try {
    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    verified = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      publicKey,
      Buffer.from(parts[2], 'base64url'),
    );
  } catch {
    verified = false;
  }
  if (!verified) throw new ProviderError('WorkOS access token signature is invalid', { code: 'invalid_token' });

  return {
    verified: true,
    userId: payload.sub || null,
    sessionId: payload.sid || null,
    organizationId: payload.org_id || null,
    provider: 'workos',
    mock: false,
    deterministic: false,
    mode: 'api',
    fallback: false,
  };
}

/**
 * Verify a WorkOS authorization code or access/session token.
 * Input: { code } | { accessToken|sessionToken } | { actor|email }.
 * Tokens returned by WorkOS are omitted unless deps.includeTokens is true.
 * With no WorkOS configuration, actor verification is a labelled mock; a
 * configured-but-failed verification returns verified:false.
 */
async function workosVerify(input = {}, deps = {}) {
  const request = typeof input === 'string' ? { actor: input } : (input || {});
  const config = resolveConfig(deps);
  const connectorUrl = deps.connectorUrl || config.workos.connectorUrl;
  const code = request.code;
  const accessToken = request.accessToken || request.sessionToken || request.token;
  const actor = request.actor || request.email || request.userId || null;
  const apiConfigured = Boolean(config.workos.apiKey && config.workos.clientId);

  if (!connectorUrl && !apiConfigured && !accessToken) {
    return {
      verified: true,
      actor,
      method: 'mock-owner-verification',
      provider: 'workos-mock',
      mock: true,
      deterministic: true,
      mode: 'mock',
      fallback: true,
      fallbackReason: 'not_configured',
    };
  }

  try {
    if (connectorUrl) {
      const data = await connectorCall('workos', 'workos.verify', connectorUrl, {
        code: code || null,
        accessToken: accessToken || null,
        actor,
      }, deps, config);
      return {
        verified: data.verified === true || Boolean(data.user || data.userId || data.id),
        actor: data.actor || actor,
        user: data.user || null,
        userId: data.userId || data.user?.id || data.id || null,
        provider: 'workos-connector',
        mock: data.mock === true,
        deterministic: data.deterministic === true,
        mode: 'connector',
        fallback: false,
      };
    }

    if (code) {
      if (!apiConfigured) throw new ProviderError('WorkOS API is not configured', { code: 'not_configured' });
      const data = await requestJson(
        'WorkOS',
        `${config.workos.apiBaseUrl}/user_management/authenticate`,
        jsonInit('POST', { authorization: `Bearer ${config.workos.apiKey}` }, {
          client_id: config.workos.clientId,
          grant_type: 'authorization_code',
          code,
        }),
        deps,
        config,
      );
      return {
        verified: Boolean(data?.user),
        actor: data?.user?.email || actor,
        user: sanitize(data?.user || null),
        userId: data?.user?.id || null,
        authenticationMethod: data?.authentication_method || null,
        hasAccessToken: Boolean(data?.access_token),
        hasRefreshToken: Boolean(data?.refresh_token),
        ...(deps.includeTokens ? {
          accessToken: data?.access_token || null,
          refreshToken: data?.refresh_token || null,
        } : {}),
        provider: 'workos',
        mock: false,
        deterministic: false,
        mode: 'api',
        fallback: false,
      };
    }

    if (accessToken) return verifyWorkosAccessToken(accessToken, config, deps);

    const auth = await workosAuthUrl(request, { ...deps, config });
    return {
      verified: false,
      actor,
      requiresAuth: true,
      authUrl: auth.url,
      provider: 'workos',
      mock: auth.mock,
      deterministic: auth.deterministic,
      mode: auth.mode,
      fallback: auth.fallback,
      fallbackReason: 'code_or_token_required',
    };
  } catch (error) {
    if (shouldThrow(deps)) throw error;
    return {
      verified: false,
      actor,
      provider: 'workos-mock',
      mock: true,
      deterministic: true,
      mode: 'mock',
      fallback: true,
      fallbackReason: 'provider_error',
      error: errorInfo(error),
    };
  }
}

/**
 * Secret-free provider status. Accepts deps ({ env } / { config }), an
 * env-like object, or no argument for process.env.
 */
function status(depsOrEnv = {}) {
  if (depsOrEnv && (depsOrEnv.env || depsOrEnv.config)) {
    return configStatus(resolveConfig(depsOrEnv));
  }
  return configStatus(depsOrEnv || {});
}

/** One-token ping per LLM provider: proves the key works AND has credit
 *  (a models-list read succeeds even on an empty balance). Cost is a
 *  fraction of a cent; the endpoint that calls this is signed-in only. */
async function llmPing(provider, config, deps) {
  const model = provider === config.llm.provider ? config.llm.model : DEFAULT_LLM_MODELS[provider];
  if (provider === 'openai') {
    await requestJson('OpenAI', `${config.llm.baseUrls.openai}/chat/completions`,
      jsonInit('POST', { authorization: `Bearer ${config.llm.apiKeys.openai}` }, {
        model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }],
      }), deps, config);
  } else if (provider === 'gemini') {
    await requestJson('Gemini', `${config.llm.baseUrls.gemini}/models/${encodeURIComponent(model)}:generateContent`,
      jsonInit('POST', { 'x-goog-api-key': config.llm.apiKeys.gemini }, {
        contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
        generationConfig: { maxOutputTokens: 1 },
      }), deps, config);
  } else {
    await requestJson('Anthropic', `${config.llm.baseUrls.anthropic}/messages`,
      jsonInit('POST', { 'x-api-key': config.llm.apiKeys.anthropic, 'anthropic-version': '2023-06-01' }, {
        model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }],
      }), deps, config);
  }
  return { provider, model, mode: 'api', creditProven: true };
}

/** Live verification: identity/list reads plus a one-token LLM ping and a
 *  Deepgram project/balance read, so "configured" is separated from
 *  "actually working with credit". Returns booleans, classified errors and
 *  (Deepgram) balance amounts — never secret values. */
async function verifyProviders(deps = {}) {
  const config = resolveConfig(deps);
  const out = {};
  const attempt = async (id, configured, fn) => {
    if (!configured) { out[id] = { configured: false, ok: false, note: 'not configured' }; return; }
    try { out[id] = { configured: true, ok: true, ...(await fn()) }; }
    catch (e) { out[id] = { configured: true, ok: false, error: errorInfo(e) }; }
  };
  // LLM: test every configured provider, not just the routed one, so a dead
  // primary key is visible even when the fallback chain covers for it.
  const llmProviders = {};
  for (const provider of LLM_PROVIDERS) {
    if (!config.llm.apiKeys[provider]) {
      llmProviders[provider] = { configured: false, ok: false, note: 'not configured' };
      continue;
    }
    try {
      llmProviders[provider] = { configured: true, ok: true, ...(await llmPing(provider, config, deps)) };
    } catch (e) {
      llmProviders[provider] = { configured: true, ok: false, provider, error: errorInfo(e) };
    }
  }
  const llmConfigured = LLM_PROVIDERS.filter((provider) => config.llm.apiKeys[provider]);
  out.llm = {
    configured: llmConfigured.length > 0,
    ok: llmConfigured.some((provider) => llmProviders[provider].ok),
    routedProvider: config.llm.provider,
    routingOrder: llmConfigured,
    providers: llmProviders,
    ...(llmConfigured.length ? {} : { note: 'not configured' }),
  };
  await attempt('deepgram', Boolean(config.deepgram.apiKey), async () => {
    const headers = { authorization: `Token ${config.deepgram.apiKey}`, accept: 'application/json' };
    const data = await requestJson('Deepgram', `${config.deepgram.baseUrl}/projects`, { method: 'GET', headers }, deps, config);
    const projects = Array.isArray(data?.projects) ? data.projects : [];
    let balances = null;
    const projectId = projects[0]?.project_id;
    if (projectId) {
      try {
        const bal = await requestJson('Deepgram', `${config.deepgram.baseUrl}/projects/${encodeURIComponent(projectId)}/balances`, { method: 'GET', headers }, deps, config);
        balances = (Array.isArray(bal?.balances) ? bal.balances : [])
          .map((entry) => ({ amount: entry?.amount ?? null, units: entry?.units || null }));
      } catch { balances = null; }
    }
    return { mode: 'api', model: config.deepgram.model, projectCount: projects.length, balances };
  });
  await attempt('box', boxConfigured(config), async () => {
    const token = await boxAccessToken(config, deps);
    const me = await requestJson('Box', `${config.box.apiBaseUrl}/users/me`, {
      method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    }, deps, config);
    return { authMode: config.box.accessToken ? 'access-token' : 'client-credentials', identityType: me?.type || null };
  });
  await attempt('pinecone', Boolean(config.pinecone.apiKey), async () => {
    const host = await resolvePineconeHost(config, deps);
    return { indexHostResolved: Boolean(host) };
  });
  await attempt('workos', Boolean(config.workos.apiKey && config.workos.clientId), async () => {
    await requestJson('WorkOS', `${config.workos.apiBaseUrl}/organizations?limit=1`, {
      method: 'GET', headers: { authorization: `Bearer ${config.workos.apiKey}`, accept: 'application/json' },
    }, deps, config);
    return { redirectConfigured: Boolean(config.workos.redirectUri) };
  });
  return out;
}

module.exports = {
  verifyProviders,
  ProviderError,
  boxSave,
  configStatus,
  deterministicEmbedding,
  deterministicSpec,
  llmGenerateSpec,
  pineconeSearch,
  pineconeUpsert,
  status,
  transcribeAudio,
  workosAuthUrl,
  workosVerify,
};
