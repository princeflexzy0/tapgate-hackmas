'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { configStatus, loadConfig } = require('../src/config');
const {
  boxSave,
  llmGenerateSpec,
  pineconeSearch,
  pineconeUpsert,
  status,
  transcribeAudio,
  workosAuthUrl,
  verifyProviders,
  workosVerify,
} = require('../src/providers');

function fakeResponse(body, statusCode = 200) {
  return {
    ok: statusCode >= 200 && statusCode < 300,
    status: statusCode,
    async text() { return typeof body === 'string' ? body : JSON.stringify(body); },
    async json() { return body; },
  };
}

function captureFetch(handler) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  return { calls, fetch };
}

const specJson = JSON.stringify({
  kind: 'crm',
  title: 'Client Pipeline',
  fields: ['name', 'stage', 'nextStep'],
  stages: ['Lead', 'Won'],
  accent: '#123abc',
  reminders: [{ text: 'chase invoices', cadence: 'every friday', active: true }],
  summary: 'A private client pipeline.',
});

test('configStatus reports configured booleans and modes without secret values', () => {
  const env = {
    GENESIS_LLM_PROVIDER: 'gemini',
    GOOGLE_API_KEY: 'test-google-secret',
    DEEPGRAM_API_KEY: 'test-deepgram-secret',
    PINECONE_API_KEY: 'test-pinecone-secret',
    PINECONE_INDEX: 'genesis-memory',
    BOX_ACCESS_TOKEN: 'test-box-secret',
    BOX_FOLDER_ID: 'folder-123',
    WORKOS_API_KEY: 'test-workos-secret',
    WORKOS_CLIENT_ID: 'client_test',
    WORKOS_REDIRECT_URI: 'https://example.test/callback',
    PINECONE_CONNECTOR_URL: 'https://connector.example.test/pinecone?token=hidden',
  };

  const result = configStatus(env);
  assert.equal(result.llm.provider, 'gemini');
  assert.equal(result.llm.apiConfigured, true);
  assert.equal(result.llm.providers.gemini.configured, true);
  assert.equal(result.deepgram.configured, true);
  assert.equal(result.pinecone.mode, 'connector');
  assert.equal(result.pinecone.indexConfigured, true);
  assert.equal(result.box.folderConfigured, true);
  assert.equal(result.workos.authUrlConfigured, true);
  assert.deepEqual(status({ env }), result);

  const serialised = JSON.stringify(result);
  const sensitiveValues = [
    env.GOOGLE_API_KEY, env.DEEPGRAM_API_KEY, env.PINECONE_API_KEY, env.PINECONE_INDEX,
    env.BOX_ACCESS_TOKEN, env.BOX_FOLDER_ID, env.WORKOS_API_KEY, env.WORKOS_CLIENT_ID,
    env.WORKOS_REDIRECT_URI, env.PINECONE_CONNECTOR_URL,
  ];
  for (const secret of sensitiveValues) assert.equal(serialised.includes(secret), false);
  assert.equal(loadConfig(env).llm.apiKeys.gemini, 'test-google-secret');
});

test('unconfigured providers use explicitly labelled mock/deterministic fallback', async () => {
  const env = {};

  const spec = await llmGenerateSpec('A CRM for my freelance clients', { env });
  assert.equal(spec.kind, 'crm');
  assert.equal(spec.spec.title, spec.title);
  assert.equal(spec.provider, 'deterministic-fallback');
  assert.equal(spec.mock, true);
  assert.equal(spec.deterministic, true);
  assert.equal(spec.fallbackReason, 'not_configured');

  const heard = await transcribeAudio({ transcript: 'Track my spending' }, { env });
  assert.equal(heard.transcript, 'Track my spending');
  assert.equal(heard.provider, 'deepgram-mock');
  assert.equal(heard.mock, true);

  const upsert = await pineconeUpsert({ records: [{ id: 'app-1', text: 'client CRM' }] }, { env });
  assert.equal(upsert.upsertedCount, 1);
  assert.equal(upsert.provider, 'pinecone-mock');
  assert.equal(upsert.mock, true);

  const search = await pineconeSearch({ query: 'client CRM' }, { env });
  assert.equal(search.matches.length, 1);
  assert.equal(search.mock, true);
  assert.equal(search.deterministic, true);

  const saved = await boxSave({ name: 'app.json', app: { title: 'CRM' } }, { env });
  assert.equal(saved.saved, true);
  assert.match(saved.fileId, /^mock-box-/);
  assert.equal(saved.mock, true);

  const verified = await workosVerify({ actor: 'owner@example.test' }, { env });
  assert.equal(verified.verified, true);
  assert.equal(verified.provider, 'workos-mock');
  assert.equal(verified.mock, true);

  const auth = await workosAuthUrl({ state: 'abc' }, { env });
  assert.match(auth.url, /^mock:\/\/workos\/auth/);
  assert.equal(auth.mock, true);
});

test('llmGenerateSpec calls OpenAI with injected fetch and returns a normalised spec', async () => {
  const { calls, fetch } = captureFetch(async () => fakeResponse({
    choices: [{ message: { content: specJson } }],
  }));
  const result = await llmGenerateSpec('Build a client CRM', {
    env: { OPENAI_API_KEY: 'test-openai-secret', GENESIS_LLM_MODEL: 'test-model' },
    fetch,
  });

  assert.equal(result.title, 'Client Pipeline');
  assert.equal(result.provider, 'openai');
  assert.equal(result.model, 'test-model');
  assert.equal(result.mock, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer test-openai-secret');
  assert.equal(JSON.parse(calls[0].init.body).model, 'test-model');
  assert.equal(JSON.stringify(result).includes('test-openai-secret'), false);
});

test('llmGenerateSpec supports Gemini alias and Anthropic direct APIs', async () => {
  const gemini = captureFetch(async () => fakeResponse({
    candidates: [{ content: { parts: [{ text: specJson }] } }],
  }));
  const geminiResult = await llmGenerateSpec('Build a client CRM', {
    env: { GENESIS_LLM_PROVIDER: 'gemini', GOOGLE_API_KEY: 'test-google-secret' },
    fetch: gemini.fetch,
  });
  assert.equal(geminiResult.provider, 'gemini');
  assert.match(gemini.calls[0].url, /generativelanguage\.googleapis\.com\/v1beta\/models\/.+:generateContent/);
  assert.equal(gemini.calls[0].init.headers['x-goog-api-key'], 'test-google-secret');

  const anthropic = captureFetch(async () => fakeResponse({
    content: [{ type: 'text', text: specJson }],
  }));
  const anthropicResult = await llmGenerateSpec('Build a client CRM', {
    env: { GENESIS_LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'test-anthropic-secret' },
    fetch: anthropic.fetch,
  });
  assert.equal(anthropicResult.provider, 'anthropic');
  assert.equal(anthropic.calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(anthropic.calls[0].init.headers['x-api-key'], 'test-anthropic-secret');
  assert.equal(anthropic.calls[0].init.headers['anthropic-version'], '2023-06-01');
});

test('connector URL overrides direct LLM credentials; errors and timeouts fall back labelled', async () => {
  const connector = captureFetch(async () => fakeResponse({ spec: JSON.parse(specJson) }));
  const viaConnector = await llmGenerateSpec('Build a client CRM', {
    env: {
      OPENAI_API_KEY: 'test-openai-secret',
      GENESIS_LLM_CONNECTOR_URL: 'https://connector.example.test/llm',
    },
    fetch: connector.fetch,
  });
  assert.equal(viaConnector.provider, 'openai-connector');
  assert.equal(viaConnector.mode, 'connector');
  assert.equal(connector.calls[0].url, 'https://connector.example.test/llm');
  assert.equal(connector.calls[0].init.headers.authorization, undefined);
  assert.equal(JSON.parse(connector.calls[0].init.body).operation, 'llm.generate_spec');

  const failing = captureFetch(async () => fakeResponse({ error: 'nope' }, 503));
  const fallback = await llmGenerateSpec('Track my spending', {
    env: { OPENAI_API_KEY: 'test-openai-secret' },
    fetch: failing.fetch,
  });
  assert.equal(fallback.kind, 'tracker');
  assert.equal(fallback.mock, true);
  assert.equal(fallback.fallbackReason, 'provider_error');
  assert.equal(fallback.error.status, 503);

  const timedOut = await llmGenerateSpec('Track my spending', {
    env: { OPENAI_API_KEY: 'test-openai-secret' },
    fetch: async () => new Promise(() => {}),
    timeoutMs: 5,
  });
  assert.equal(timedOut.mock, true);
  assert.equal(timedOut.error.code, 'timeout');

  await assert.rejects(
    llmGenerateSpec('Track my spending', {
      env: { OPENAI_API_KEY: 'test-openai-secret' },
      fetch: failing.fetch,
      throwOnError: true,
    }),
    /OpenAI request failed \(HTTP 503\)/,
  );
});

test('LLM routing: Gemini first in auto, dead-credit provider falls through to the next, errors surfaced', async () => {
  // Both keys set, Gemini out of credit -> OpenAI must answer, not deterministic.
  const chain = captureFetch(async (url) => {
    if (url.includes('generativelanguage.googleapis.com')) {
      return fakeResponse({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota gone for key test-google-secret' } }, 429);
    }
    return fakeResponse({ choices: [{ message: { content: specJson } }] });
  });
  const routed = await llmGenerateSpec('Build a client CRM', {
    env: { GEMINI_API_KEY: 'test-google-secret', OPENAI_API_KEY: 'test-openai-secret' },
    fetch: chain.fetch,
  });
  assert.equal(routed.provider, 'openai');
  assert.equal(routed.fallback, false);
  assert.equal(routed.attempts.length, 2);
  assert.equal(routed.attempts[0].provider, 'gemini');
  assert.equal(routed.attempts[0].ok, false);
  assert.equal(routed.attempts[0].error.reason, 'out_of_credit');
  assert.equal(routed.attempts[0].error.status, 429);
  assert.equal(routed.attempts[1].provider, 'openai');
  assert.equal(routed.attempts[1].ok, true);
  assert.match(routed.note, /gemini failed/);
  assert.equal(JSON.stringify(routed).includes('test-google-secret'), false);
  assert.equal(JSON.stringify(routed).includes('test-openai-secret'), false);

  // Auto with both healthy picks Gemini first.
  const healthy = captureFetch(async () => fakeResponse({
    candidates: [{ content: { parts: [{ text: specJson }] } }],
  }));
  const first = await llmGenerateSpec('Build a client CRM', {
    env: { GEMINI_API_KEY: 'test-google-secret', OPENAI_API_KEY: 'test-openai-secret' },
    fetch: healthy.fetch,
  });
  assert.equal(first.provider, 'gemini');
  assert.equal(first.attempts.length, 1);

  // Every configured provider failing surfaces all attempts on the fallback.
  const dead = captureFetch(async (url) => (url.includes('generativelanguage')
    ? fakeResponse({ error: { status: 'RESOURCE_EXHAUSTED' } }, 429)
    : fakeResponse({ error: { code: 'insufficient_quota', type: 'insufficient_quota' } }, 429)));
  const fallback = await llmGenerateSpec('Build a client CRM', {
    env: { GEMINI_API_KEY: 'test-google-secret', OPENAI_API_KEY: 'test-openai-secret' },
    fetch: dead.fetch,
  });
  assert.equal(fallback.provider, 'deterministic-fallback');
  assert.equal(fallback.fallbackReason, 'provider_error');
  assert.deepEqual(fallback.attemptedProviders, ['gemini', 'openai']);
  assert.equal(fallback.attempts.every((a) => a.ok === false && a.error.reason === 'out_of_credit'), true);
  assert.equal(fallback.error.reason, 'out_of_credit');
});

test('LLM routing: retired Gemini model (404) retries current Gemini models before other providers', async () => {
  const { calls, fetch } = captureFetch(async (url) => {
    if (url.includes('gemini-3.5-flash-lite')) return fakeResponse({ error: { code: 404, status: 'NOT_FOUND' } }, 404);
    return fakeResponse({ candidates: [{ content: { parts: [{ text: specJson }] } }] });
  });
  const result = await llmGenerateSpec('Build a client CRM', {
    env: { GEMINI_API_KEY: 'test-google-secret', OPENAI_API_KEY: 'test-openai-secret' },
    fetch,
  });
  assert.equal(result.provider, 'gemini');
  assert.equal(result.model, 'gemini-3.8-flash');
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].error.reason, 'model_unavailable');
  assert.equal(calls.every((c) => c.url.includes('generativelanguage')), true);
});

test('verifyProviders pings each LLM for credit and reads Deepgram balance, secret-free', async () => {
  const env = {
    GEMINI_API_KEY: 'test-google-secret',
    OPENAI_API_KEY: 'test-openai-secret',
    DEEPGRAM_API_KEY: 'test-deepgram-secret',
  };
  const { fetch } = captureFetch(async (url) => {
    if (url.includes('generativelanguage')) return fakeResponse({ candidates: [{ content: { parts: [{ text: 'p' }] } }] });
    if (url.includes('api.openai.com')) return fakeResponse({ error: { code: 'insufficient_quota' } }, 429);
    if (url.endsWith('/projects')) return fakeResponse({ projects: [{ project_id: 'proj-1' }] });
    if (url.endsWith('/balances')) return fakeResponse({ balances: [{ amount: 12.5, units: 'USD' }] });
    return fakeResponse({ error: 'unexpected ' + url }, 404);
  });
  const checks = await verifyProviders({ env, fetch });
  assert.equal(checks.llm.ok, true);
  assert.equal(checks.llm.routedProvider, 'gemini');
  assert.deepEqual(checks.llm.routingOrder, ['gemini', 'openai']);
  assert.equal(checks.llm.providers.gemini.ok, true);
  assert.equal(checks.llm.providers.gemini.creditProven, true);
  assert.equal(checks.llm.providers.openai.ok, false);
  assert.equal(checks.llm.providers.openai.error.reason, 'out_of_credit');
  assert.equal(checks.deepgram.ok, true);
  assert.deepEqual(checks.deepgram.balances, [{ amount: 12.5, units: 'USD' }]);
  assert.equal(JSON.stringify(checks).includes('secret'), false);
});

test('transcribeAudio calls Deepgram directly and falls back without losing a typed transcript', async () => {
  const { calls, fetch } = captureFetch(async () => fakeResponse({
    results: { channels: [{ alternatives: [{ transcript: 'Build a planner', confidence: 0.97 }] }] },
  }));
  const result = await transcribeAudio(
    { audio: Buffer.from('fake-audio'), contentType: 'audio/webm' },
    { env: { DEEPGRAM_API_KEY: 'test-deepgram-secret' }, fetch },
  );
  assert.equal(result.transcript, 'Build a planner');
  assert.equal(result.provider, 'deepgram');
  assert.equal(result.mock, false);
  assert.match(calls[0].url, /^https:\/\/api\.deepgram\.com\/v1\/listen\?/);
  assert.equal(calls[0].init.headers.authorization, 'Token test-deepgram-secret');
  assert.equal(Buffer.isBuffer(calls[0].init.body), true);

  const fallback = await transcribeAudio(
    { audioBase64: Buffer.from('x').toString('base64'), transcript: 'typed fallback' },
    {
      env: { DEEPGRAM_API_KEY: 'test-deepgram-secret' },
      fetch: async () => fakeResponse({ error: 'down' }, 500),
    },
  );
  assert.equal(fallback.transcript, 'typed fallback');
  assert.equal(fallback.mock, true);
  assert.equal(fallback.fallbackReason, 'provider_error');
});

test('Pinecone upsert/search use the index host, Api-Key header, and deterministic text embedding', async () => {
  const { calls, fetch } = captureFetch(async (url) => {
    if (url.endsWith('/vectors/upsert')) return fakeResponse({ upsertedCount: 1 });
    if (url.endsWith('/query')) {
      return fakeResponse({ matches: [{ id: 'app-1', score: 0.91, metadata: { kind: 'crm' } }] });
    }
    return fakeResponse({ error: 'unexpected' }, 404);
  });
  const env = {
    PINECONE_API_KEY: 'test-pinecone-secret',
    PINECONE_HOST: 'genesis-index.svc.example.test',
    PINECONE_NAMESPACE: 'owner',
    PINECONE_EMBEDDING_DIMENSION: '16',
  };

  const upsert = await pineconeUpsert(
    { records: [{ id: 'app-1', text: 'client CRM', metadata: { kind: 'crm' } }] },
    { env, fetch },
  );
  assert.equal(upsert.upsertedCount, 1);
  assert.equal(upsert.provider, 'pinecone');
  assert.equal(upsert.embedding, 'deterministic-hash');
  assert.equal(calls[0].url, 'https://genesis-index.svc.example.test/vectors/upsert');
  assert.equal(calls[0].init.headers['Api-Key'], 'test-pinecone-secret');
  const upsertBody = JSON.parse(calls[0].init.body);
  assert.equal(upsertBody.namespace, 'owner');
  assert.equal(upsertBody.vectors[0].values.length, 16);

  const search = await pineconeSearch({ query: 'client CRM', topK: 3 }, { env, fetch });
  assert.equal(search.matches[0].id, 'app-1');
  assert.equal(search.mock, false);
  assert.equal(calls[1].url, 'https://genesis-index.svc.example.test/query');
  assert.equal(JSON.parse(calls[1].init.body).topK, 3);
});

test('Pinecone connector override wins and a configured failure does not claim an upsert', async () => {
  const connector = captureFetch(async () => fakeResponse({ matches: [{ id: 'x', score: 1 }] }));
  const result = await pineconeSearch({ query: 'crm' }, {
    env: {
      PINECONE_API_KEY: 'test-pinecone-secret',
      PINECONE_HOST: 'index.example.test',
      PINECONE_CONNECTOR_URL: 'https://connector.example.test/pinecone',
    },
    fetch: connector.fetch,
  });
  assert.equal(result.provider, 'pinecone-connector');
  assert.equal(connector.calls[0].init.headers['Api-Key'], undefined);
  assert.equal(JSON.parse(connector.calls[0].init.body).operation, 'pinecone.search');

  const failed = await pineconeUpsert(
    { vectors: [{ id: 'app-1', values: [0.1, 0.2] }] },
    {
      env: { PINECONE_API_KEY: 'test-pinecone-secret', PINECONE_HOST: 'index.example.test' },
      fetch: async () => fakeResponse({ error: 'down' }, 500),
    },
  );
  assert.equal(failed.upsertedCount, 0);
  assert.equal(failed.mock, true);
  assert.equal(failed.fallbackReason, 'provider_error');
});

test('boxSave uploads multipart content and versions an existing file on conflict', async () => {
  const { calls, fetch } = captureFetch(async (url) => {
    if (url.endsWith('/files/content')) {
      return fakeResponse({
        code: 'item_name_in_use',
        context_info: { conflicts: { id: 'file-123' } },
      }, 409);
    }
    return fakeResponse({ entries: [{ id: 'file-123', name: 'app.json', size: 42 }] });
  });
  const result = await boxSave(
    { name: 'app.json', app: { title: 'CRM' } },
    {
      env: { BOX_ACCESS_TOKEN: 'test-box-secret', BOX_FOLDER_ID: 'folder-123' },
      fetch,
    },
  );

  assert.equal(result.saved, true);
  assert.equal(result.fileId, 'file-123');
  assert.equal(result.provider, 'box');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://upload.box.com/api/2.0/files/content');
  assert.equal(calls[1].url, 'https://upload.box.com/api/2.0/files/file-123/content');
  assert.equal(calls[0].init.headers.authorization, 'Bearer test-box-secret');
  assert.equal(calls[0].init.body.get('file').name, 'app.json');
  assert.deepEqual(JSON.parse(calls[0].init.body.get('attributes')), {
    name: 'app.json',
    parent: { id: 'folder-123' },
  });
});

test('WorkOS auth URL and code verification use the real API shape without exposing tokens', async () => {
  const env = {
    WORKOS_API_KEY: 'test-workos-secret',
    WORKOS_CLIENT_ID: 'client_test',
    WORKOS_REDIRECT_URI: 'https://example.test/auth/callback',
  };
  const auth = await workosAuthUrl({ state: 'state-123' }, { env });
  const authUrl = new URL(auth.url);
  assert.equal(auth.mock, false);
  assert.equal(authUrl.origin + authUrl.pathname, 'https://api.workos.com/user_management/authorize');
  assert.equal(authUrl.searchParams.get('client_id'), 'client_test');
  assert.equal(authUrl.searchParams.get('provider'), 'authkit');
  assert.equal(authUrl.searchParams.get('state'), 'state-123');

  const { calls, fetch } = captureFetch(async () => fakeResponse({
    user: { id: 'user_123', email: 'owner@example.test' },
    access_token: 'test-access-token',
    refresh_token: 'test-refresh-token',
    authentication_method: 'MagicAuth',
  }));
  const verified = await workosVerify({ code: 'code-123' }, { env, fetch });
  assert.equal(verified.verified, true);
  assert.equal(verified.userId, 'user_123');
  assert.equal(verified.hasAccessToken, true);
  assert.equal(verified.accessToken, undefined);
  assert.equal(JSON.stringify(verified).includes('test-access-token'), false);
  assert.equal(calls[0].url, 'https://api.workos.com/user_management/authenticate');
  assert.equal(calls[0].init.headers.authorization, 'Bearer test-workos-secret');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    client_id: 'client_test',
    grant_type: 'authorization_code',
    code: 'code-123',
  });

  const failed = await workosVerify({ code: 'bad-code' }, {
    env,
    fetch: async () => fakeResponse({ error: 'invalid' }, 401),
  });
  assert.equal(failed.verified, false);
  assert.equal(failed.mock, true);
  assert.equal(failed.fallbackReason, 'provider_error');
});

test('WorkOS access-token verification checks the RS256 signature against JWKS', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'RS256', typ: 'JWT', kid: 'test-key' });
  const payload = encode({
    iss: 'https://api.workos.com',
    client_id: 'client_test',
    sub: 'user_123',
    sid: 'session_123',
    exp: Math.floor(Date.now() / 1000) + 300,
  });
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  const token = `${header}.${payload}.${signature}`;

  const { calls, fetch } = captureFetch(async () => fakeResponse({ keys: [jwk] }));
  const result = await workosVerify(
    { accessToken: token },
    { env: { WORKOS_API_KEY: 'test-workos-secret', WORKOS_CLIENT_ID: 'client_test' }, fetch },
  );
  assert.equal(result.verified, true);
  assert.equal(result.userId, 'user_123');
  assert.equal(result.sessionId, 'session_123');
  assert.equal(calls[0].url, 'https://api.workos.com/sso/jwks/client_test');
});

test('Pinecone index name resolves its host; remaining connector overrides are honoured', async () => {
  const pinecone = captureFetch(async (url) => {
    if (url === 'https://api.pinecone.io/indexes/genesis-memory') {
      return fakeResponse({ host: 'resolved-index.svc.example.test' });
    }
    if (url.endsWith('/describe_index_stats')) return fakeResponse({ dimension: 8 });
    if (url.endsWith('/query')) return fakeResponse({ matches: [] });
    return fakeResponse({ error: 'unexpected' }, 404);
  });
  const search = await pineconeSearch({ query: 'crm' }, {
    env: { PINECONE_API_KEY: 'test-pinecone-secret', PINECONE_INDEX: 'genesis-memory' },
    fetch: pinecone.fetch,
  });
  assert.equal(search.provider, 'pinecone');
  assert.deepEqual(pinecone.calls.map((call) => call.url), [
    'https://api.pinecone.io/indexes/genesis-memory',
    'https://resolved-index.svc.example.test/describe_index_stats',
    'https://resolved-index.svc.example.test/query',
  ]);
  assert.equal(JSON.parse(pinecone.calls[2].init.body).vector.length, 8);

  const connector = captureFetch(async (url, init) => {
    const operation = JSON.parse(init.body).operation;
    if (operation === 'deepgram.transcribe') return fakeResponse({ transcript: 'via connector', confidence: 0.9 });
    if (operation === 'box.save') return fakeResponse({ saved: true, fileId: 'connector-file', name: 'app.json' });
    if (operation === 'workos.verify') return fakeResponse({ verified: true, userId: 'user_connector' });
    if (operation === 'workos.auth_url') return fakeResponse({ url: 'https://connector.example.test/auth' });
    return fakeResponse({ error: 'unexpected' }, 404);
  });
  const env = {
    DEEPGRAM_CONNECTOR_URL: 'https://connector.example.test/deepgram',
    BOX_CONNECTOR_URL: 'https://connector.example.test/box',
    WORKOS_CONNECTOR_URL: 'https://connector.example.test/workos',
  };
  assert.equal((await transcribeAudio({ audioBase64: 'eA==' }, { env, fetch: connector.fetch })).provider, 'deepgram-connector');
  assert.equal((await boxSave({ name: 'app.json', content: '{}' }, { env, fetch: connector.fetch })).fileId, 'connector-file');
  assert.equal((await workosVerify({ actor: 'owner@example.test' }, { env, fetch: connector.fetch })).userId, 'user_connector');
  assert.equal((await workosAuthUrl({}, { env, fetch: connector.fetch })).url, 'https://connector.example.test/auth');
});

test('.env.example lists required provider names with blank values only', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
  const assignments = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (match) assignments.set(match[1], match[2]);
  }

  const required = [
    'GENESIS_LLM_PROVIDER', 'GENESIS_LLM_MODEL', 'GENESIS_LLM_CONNECTOR_URL',
    'OPENAI_API_KEY', 'OPENAI_CONNECTOR_URL',
    'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_CONNECTOR_URL',
    'ANTHROPIC_API_KEY', 'ANTHROPIC_CONNECTOR_URL',
    'DEEPGRAM_API_KEY', 'DEEPGRAM_CONNECTOR_URL',
    'PINECONE_API_KEY', 'PINECONE_HOST', 'PINECONE_INDEX', 'PINECONE_CONNECTOR_URL',
    'BOX_ACCESS_TOKEN', 'BOX_FOLDER_ID', 'BOX_CONNECTOR_URL',
    'WORKOS_API_KEY', 'WORKOS_CLIENT_ID', 'WORKOS_CONNECTOR_URL',
  ];
  for (const name of required) {
    assert.equal(assignments.has(name), true, `${name} missing from .env.example`);
    assert.equal(assignments.get(name), '', `${name} must have no value in .env.example`);
  }
});


test('Box client credentials mint a token; Pinecone key-only auto-discovers index; verify is secret-free', async () => {
  const env = {
    BOX_CLIENT_ID: 'box-client', BOX_CLIENT_SECRET: 'box-secret', BOX_ENTERPRISE_ID: 'ent-1',
    PINECONE_API_KEY: 'pc-secret',
    WORKOS_API_KEY: 'sk_test_x', WORKOS_CLIENT_ID: 'client_test',
    RAILWAY_PUBLIC_DOMAIN: 'genesis.example.test',
  };
  const st = configStatus(env);
  assert.equal(st.box.configured, true);
  assert.equal(st.box.clientCredentialsConfigured, true);
  assert.equal(st.pinecone.configured, true);
  assert.equal(st.workos.redirectConfigured, true);
  assert.equal(JSON.stringify(st).includes('box-secret'), false);

  const { calls, fetch } = captureFetch(async (url) => {
    if (url === 'https://api.box.com/oauth2/token') return fakeResponse({ access_token: 'minted', expires_in: 3600 });
    if (url.endsWith('/users/me')) return fakeResponse({ type: 'user', id: 'u1' });
    if (url === 'https://api.pinecone.io/indexes') return fakeResponse({ indexes: [{ name: 'genesis-memory', host: 'idx.svc.example.test' }] });
    if (url.includes('api.workos.com/organizations')) return fakeResponse({ data: [] });
    if (url.endsWith('/files/content')) return fakeResponse({ entries: [{ id: 'f1', name: 'app.json', size: 2 }] });
    return fakeResponse({ error: 'unexpected ' + url }, 404);
  });
  const saved = await boxSave({ name: 'app.json', content: '{}' }, { env, fetch });
  assert.equal(saved.provider, 'box');
  const tokenCall = calls.find((c) => c.url === 'https://api.box.com/oauth2/token');
  assert.match(tokenCall.init.body, /grant_type=client_credentials/);
  assert.match(tokenCall.init.body, /box_subject_type=enterprise/);
  const upload = calls.find((c) => c.url.endsWith('/files/content'));
  assert.equal(upload.init.headers.authorization, 'Bearer minted');

  const checks = await verifyProviders({ env, fetch });
  assert.equal(checks.box.ok, true);
  assert.equal(checks.box.authMode, 'client-credentials');
  assert.equal(checks.pinecone.ok, true);
  assert.equal(checks.workos.ok, true);
  assert.equal(JSON.stringify(checks).includes('box-secret'), false);
  assert.equal(JSON.stringify(checks).includes('minted'), false);
});
