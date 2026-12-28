'use strict';

/**
 * GENESIS provider configuration.
 *
 * Secrets are read from the environment only. `loadConfig()` returns the
 * internal configuration used by provider adapters; `configStatus()` is the
 * only shape that should be exposed to a UI/API caller. Status deliberately
 * contains configured booleans and non-secret routing labels (provider/mode),
 * never credential, token, host, folder, client-id, or connector-URL values.
 */

const DEFAULT_TIMEOUT_MS = 15_000;
// Auto-routing order: Gemini first (owner's primary key/credit), then OpenAI,
// then Anthropic. llmGenerateSpec walks this list, so one provider being out
// of credit never silently drops GENESIS to the deterministic builder while
// another configured provider could have answered.
const LLM_PROVIDERS = Object.freeze(['gemini', 'openai', 'anthropic']);
const DEFAULT_LLM_MODELS = Object.freeze({
  openai: 'gpt-4o-mini',
  // gemini-2.0-flash is retired (live 404, 2026-12-28); 3.5-flash-lite is
  // Google's current replacement for 2.5-flash, free-tier eligible.
  gemini: 'gemini-3.5-flash-lite',
  anthropic: 'claude-3-5-sonnet-latest',
});

// If a provider retires the configured model (HTTP 404), routing retries the
// same provider with these current models before giving up on it.
const LLM_MODEL_FALLBACKS = Object.freeze({
  gemini: Object.freeze(['gemini-3.8-flash', 'gemini-2.5-flash']),
  openai: Object.freeze([]),
  anthropic: Object.freeze([]),
});

function clean(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function firstClean(env, names) {
  for (const name of names) {
    const value = clean(env && env[name]);
    if (value) return value;
  }
  return undefined;
}

function parseTimeout(value) {
  const parsed = Number.parseInt(clean(value), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  // Keep a typo in deployment config from creating an effectively unbounded
  // request, while still allowing slow transcription/upload calls.
  return Math.min(Math.max(parsed, 1), 120_000);
}

function normalizeLlmProvider(value) {
  const provider = clean(value)?.toLowerCase();
  if (!provider || provider === 'auto') return 'auto';
  if (provider === 'google') return 'gemini';
  if (provider === 'claude') return 'anthropic';
  if (LLM_PROVIDERS.includes(provider)) return provider;
  if (['deterministic', 'mock', 'none', 'off'].includes(provider)) return 'deterministic';
  return 'auto';
}

function trimTrailingSlash(value) {
  return value ? value.replace(/\/+$/, '') : undefined;
}

function loadConfig(env = process.env) {
  const source = env || {};

  const requestedProvider = normalizeLlmProvider(source.GENESIS_LLM_PROVIDER);
  const llmApiKeys = {
    openai: clean(source.OPENAI_API_KEY),
    // GEMINI_API_KEY is the primary name; GOOGLE_API_KEY is the common alias
    // used by Google AI tooling.
    gemini: firstClean(source, ['GEMINI_API_KEY', 'GOOGLE_API_KEY']),
    anthropic: clean(source.ANTHROPIC_API_KEY),
  };
  const llmConnectorUrls = {
    generic: clean(source.GENESIS_LLM_CONNECTOR_URL),
    openai: clean(source.OPENAI_CONNECTOR_URL),
    gemini: clean(source.GEMINI_CONNECTOR_URL),
    anthropic: clean(source.ANTHROPIC_CONNECTOR_URL),
  };

  let selectedProvider = requestedProvider;
  if (selectedProvider === 'auto') {
    selectedProvider = LLM_PROVIDERS.find((provider) => llmApiKeys[provider] || llmConnectorUrls[provider])
      || (llmConnectorUrls.generic ? 'openai' : 'deterministic');
  }

  const configuredModel = clean(source.GENESIS_LLM_MODEL);
  const model = selectedProvider === 'deterministic'
    ? undefined
    : (configuredModel || DEFAULT_LLM_MODELS[selectedProvider]);

  const config = {
    timeoutMs: parseTimeout(source.GENESIS_PROVIDER_TIMEOUT_MS),
    llm: {
      requestedProvider,
      provider: selectedProvider,
      model,
      apiKeys: llmApiKeys,
      connectorUrls: llmConnectorUrls,
      connectorUrl: selectedProvider === 'deterministic'
        ? undefined
        : (llmConnectorUrls[selectedProvider] || llmConnectorUrls.generic),
      baseUrls: {
        openai: trimTrailingSlash(clean(source.OPENAI_BASE_URL)) || 'https://api.openai.com/v1',
        gemini: trimTrailingSlash(clean(source.GEMINI_BASE_URL)) || 'https://generativelanguage.googleapis.com/v1beta',
        anthropic: trimTrailingSlash(clean(source.ANTHROPIC_BASE_URL)) || 'https://api.anthropic.com/v1',
      },
    },
    deepgram: {
      apiKey: clean(source.DEEPGRAM_API_KEY),
      connectorUrl: clean(source.DEEPGRAM_CONNECTOR_URL),
      baseUrl: trimTrailingSlash(clean(source.DEEPGRAM_BASE_URL)) || 'https://api.deepgram.com/v1',
      model: clean(source.DEEPGRAM_MODEL) || 'nova-3',
    },
    pinecone: {
      apiKey: clean(source.PINECONE_API_KEY),
      host: clean(source.PINECONE_HOST),
      index: clean(source.PINECONE_INDEX),
      namespace: clean(source.PINECONE_NAMESPACE),
      embeddingDimension: (() => {
        const parsed = Number.parseInt(clean(source.PINECONE_EMBEDDING_DIMENSION), 10);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
      })(),
      connectorUrl: clean(source.PINECONE_CONNECTOR_URL),
      controlPlaneUrl: trimTrailingSlash(clean(source.PINECONE_CONTROL_PLANE_URL)) || 'https://api.pinecone.io',
    },
    box: {
      accessToken: clean(source.BOX_ACCESS_TOKEN),
      clientId: clean(source.BOX_CLIENT_ID),
      clientSecret: clean(source.BOX_CLIENT_SECRET),
      enterpriseId: clean(source.BOX_ENTERPRISE_ID),
      subjectType: clean(source.BOX_SUBJECT_TYPE) || 'enterprise',
      subjectId: clean(source.BOX_SUBJECT_ID) || clean(source.BOX_ENTERPRISE_ID),
      oauthUrl: trimTrailingSlash(clean(source.BOX_OAUTH_URL)) || 'https://api.box.com/oauth2/token',
      // Box's root folder is id "0"; an explicit folder is preferred for a
      // production archive but is not required for the API call to work.
      folderId: clean(source.BOX_FOLDER_ID) || '0',
      folderConfigured: Boolean(clean(source.BOX_FOLDER_ID)),
      connectorUrl: clean(source.BOX_CONNECTOR_URL),
      apiBaseUrl: trimTrailingSlash(clean(source.BOX_API_BASE_URL)) || 'https://api.box.com/2.0',
      uploadBaseUrl: trimTrailingSlash(clean(source.BOX_UPLOAD_BASE_URL)) || 'https://upload.box.com/api/2.0',
    },
    workos: {
      apiKey: clean(source.WORKOS_API_KEY),
      clientId: clean(source.WORKOS_CLIENT_ID),
      redirectUri: clean(source.WORKOS_REDIRECT_URI) || (() => {
        const base = trimTrailingSlash(clean(source.GENESIS_PUBLIC_BASE_URL))
          || (clean(source.RAILWAY_PUBLIC_DOMAIN) ? `https://${clean(source.RAILWAY_PUBLIC_DOMAIN)}` : undefined);
        return base ? `${base}/auth/callback` : undefined;
      })(),
      connectionId: clean(source.WORKOS_CONNECTION_ID),
      organizationId: clean(source.WORKOS_ORGANIZATION_ID),
      connectorUrl: clean(source.WORKOS_CONNECTOR_URL),
      apiBaseUrl: trimTrailingSlash(clean(source.WORKOS_API_BASE_URL)) || 'https://api.workos.com',
    },
  };

  return config;
}

function isLoadedConfig(value) {
  return Boolean(value && typeof value === 'object' && value.llm && value.deepgram && value.pinecone);
}

function modeFor(connectorConfigured, apiConfigured, fallbackMode) {
  if (connectorConfigured) return 'connector';
  if (apiConfigured) return 'api';
  return fallbackMode;
}

/**
 * Public, secret-free status.
 *
 * Accepts either an env-like object or the object returned by loadConfig().
 * The return value is safe to serialise: it contains no secret values and no
 * endpoint/client/folder identifiers.
 */
function configStatus(envOrConfig = process.env) {
  const config = isLoadedConfig(envOrConfig) ? envOrConfig : loadConfig(envOrConfig || {});

  const llmProviders = Object.fromEntries(LLM_PROVIDERS.map((provider) => {
    const apiConfigured = Boolean(config.llm.apiKeys[provider]);
    const connectorConfigured = Boolean(config.llm.connectorUrls[provider] || config.llm.connectorUrls.generic);
    return [provider, {
      configured: apiConfigured || connectorConfigured,
      apiConfigured,
      connectorConfigured,
    }];
  }));
  const selected = config.llm.provider;
  const llmApiConfigured = selected !== 'deterministic' && Boolean(config.llm.apiKeys[selected]);
  const llmConnectorConfigured = selected !== 'deterministic' && Boolean(config.llm.connectorUrl);

  const deepgramApiConfigured = Boolean(config.deepgram.apiKey);
  const deepgramConnectorConfigured = Boolean(config.deepgram.connectorUrl);

  const pineconeHostConfigured = Boolean(config.pinecone.host);
  const pineconeIndexConfigured = Boolean(config.pinecone.index);
  const pineconeApiConfigured = Boolean(config.pinecone.apiKey); // host/index auto-discovered via control plane
  const pineconeConnectorConfigured = Boolean(config.pinecone.connectorUrl);

  const boxApiConfigured = Boolean(config.box.accessToken || (config.box.clientId && config.box.clientSecret && config.box.subjectId));
  const boxConnectorConfigured = Boolean(config.box.connectorUrl);

  const workosApiConfigured = Boolean(config.workos.apiKey && config.workos.clientId);
  const workosConnectorConfigured = Boolean(config.workos.connectorUrl);
  const workosAuthUrlConfigured = Boolean(config.workos.clientId && config.workos.redirectUri);

  return {
    timeoutMs: config.timeoutMs,
    llm: {
      configured: llmApiConfigured || llmConnectorConfigured,
      apiConfigured: llmApiConfigured,
      connectorConfigured: llmConnectorConfigured,
      provider: selected,
      requestedProvider: config.llm.requestedProvider,
      model: config.llm.model || null,
      mode: modeFor(llmConnectorConfigured, llmApiConfigured, 'deterministic'),
      routingOrder: LLM_PROVIDERS.filter((provider) => llmProviders[provider].configured),
      providers: llmProviders,
    },
    deepgram: {
      configured: deepgramApiConfigured || deepgramConnectorConfigured,
      apiConfigured: deepgramApiConfigured,
      connectorConfigured: deepgramConnectorConfigured,
      mode: modeFor(deepgramConnectorConfigured, deepgramApiConfigured, 'mock'),
    },
    pinecone: {
      configured: pineconeApiConfigured || pineconeConnectorConfigured,
      apiConfigured: pineconeApiConfigured,
      connectorConfigured: pineconeConnectorConfigured,
      apiKeyConfigured: Boolean(config.pinecone.apiKey),
      hostConfigured: pineconeHostConfigured,
      indexConfigured: pineconeIndexConfigured,
      namespaceConfigured: Boolean(config.pinecone.namespace),
      mode: modeFor(pineconeConnectorConfigured, pineconeApiConfigured, 'mock'),
    },
    box: {
      configured: boxApiConfigured || boxConnectorConfigured,
      apiConfigured: boxApiConfigured,
      connectorConfigured: boxConnectorConfigured,
      folderConfigured: Boolean(config.box.folderConfigured),
      clientCredentialsConfigured: Boolean(config.box.clientId && config.box.clientSecret && config.box.subjectId),
      mode: modeFor(boxConnectorConfigured, boxApiConfigured, 'mock'),
    },
    workos: {
      configured: workosApiConfigured || workosConnectorConfigured,
      apiConfigured: workosApiConfigured,
      connectorConfigured: workosConnectorConfigured,
      clientConfigured: Boolean(config.workos.clientId),
      redirectConfigured: Boolean(config.workos.redirectUri),
      authUrlConfigured: workosAuthUrlConfigured || workosConnectorConfigured,
      mode: modeFor(workosConnectorConfigured, workosApiConfigured, 'mock'),
    },
  };
}

/**
 * Setup guide for the workspace provider panel: environment-variable *names*
 * only (never values), what each provider does, and what GENESIS falls back
 * to while it is unconfigured. Safe to serialise to any caller.
 */
const PROVIDER_SETUP = Object.freeze([
  Object.freeze({
    id: 'llm', label: 'AI model (LLM)', purpose: 'Designs app structure from your description',
    requiredEnv: Object.freeze(['OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY']),
    requiredNote: 'Any one of these',
    optionalEnv: Object.freeze(['GENESIS_LLM_PROVIDER', 'GENESIS_LLM_MODEL', 'GOOGLE_API_KEY']),
    fallback: 'Deterministic builder — apps still generate, without model-designed fields',
  }),
  Object.freeze({
    id: 'deepgram', label: 'Deepgram voice', purpose: 'Transcribes spoken app descriptions',
    requiredEnv: Object.freeze(['DEEPGRAM_API_KEY']),
    optionalEnv: Object.freeze(['DEEPGRAM_MODEL']),
    fallback: 'Browser speech recognition / typed prompt',
  }),
  Object.freeze({
    id: 'pinecone', label: 'Pinecone memory', purpose: 'Finds similar past apps for context',
    requiredEnv: Object.freeze(['PINECONE_API_KEY']),
    requiredNote: 'Index/host auto-discovered; PINECONE_INDEX or PINECONE_HOST pins a specific index',
    optionalEnv: Object.freeze(['PINECONE_INDEX', 'PINECONE_NAMESPACE']),
    fallback: 'Local cross-app memory only',
  }),
  Object.freeze({
    id: 'box', label: 'Box archive', purpose: 'Archives a copy of each generated app',
    requiredEnv: Object.freeze(['BOX_CLIENT_ID', 'BOX_CLIENT_SECRET', 'BOX_ENTERPRISE_ID']),
    requiredNote: 'Client Credentials Grant — GENESIS mints short-lived tokens itself; BOX_ACCESS_TOKEN also works',
    optionalEnv: Object.freeze(['BOX_FOLDER_ID', 'BOX_ACCESS_TOKEN']),
    fallback: 'Apps stay in the workspace store only',
  }),
  Object.freeze({
    id: 'workos', label: 'WorkOS sign-in', purpose: 'SSO and magic-link sign-in, no passwords',
    requiredEnv: Object.freeze(['WORKOS_API_KEY', 'WORKOS_CLIENT_ID']),
    optionalEnv: Object.freeze(['WORKOS_REDIRECT_URI']),
    fallback: 'Guest workspace — sign-in is not verified',
  }),
  Object.freeze({
    id: 'stripe', label: 'Stripe Connect', purpose: 'Global customer checkout to the seller account',
    requiredEnv: Object.freeze(['STRIPE_SECRET_KEY', 'STRIPE_CONNECT_CLIENT_ID', 'GENESIS_COMMISSION_BPS']),
    optionalEnv: Object.freeze([]),
    fallback: 'Checkout shows “setup required” — no payment is taken',
  }),
  Object.freeze({
    id: 'paystack', label: 'Paystack', purpose: 'Nigeria/Africa customer checkout to the seller subaccount',
    requiredEnv: Object.freeze(['PAYSTACK_SECRET_KEY', 'GENESIS_COMMISSION_BPS']),
    optionalEnv: Object.freeze([]),
    fallback: 'Checkout shows “setup required” — no payment is taken',
  }),
]);

function providerSetup() {
  // Plain copies so callers cannot mutate the frozen guide.
  return PROVIDER_SETUP.map((entry) => ({
    ...entry,
    requiredEnv: [...entry.requiredEnv],
    optionalEnv: [...entry.optionalEnv],
  }));
}

/**
 * Roll configStatus() + paymentStatus() up into one honest summary:
 * how many providers are configured, and which are on fallback.
 * Inputs are the already secret-free status shapes.
 */
function readinessSummary(statusShape, paymentsShape) {
  const entries = [
    ['llm', statusShape?.llm],
    ['deepgram', statusShape?.deepgram],
    ['pinecone', statusShape?.pinecone],
    ['box', statusShape?.box],
    ['workos', statusShape?.workos],
    ['stripe', paymentsShape?.stripe],
    ['paystack', paymentsShape?.paystack],
  ];
  const configured = entries.filter(([, s]) => s && s.configured).map(([id]) => id);
  const fallback = entries.filter(([, s]) => !s || !s.configured).map(([id]) => id);
  return {
    configuredCount: configured.length,
    totalCount: entries.length,
    configured,
    fallback,
    allConfigured: fallback.length === 0,
    label: fallback.length === 0
      ? 'All providers configured'
      : `${configured.length} of ${entries.length} providers configured — the rest run on labelled fallback`,
  };
}

// Short alias requested by the provider surface (`status()`).
const status = configStatus;

module.exports = {
  DEFAULT_LLM_MODELS,
  DEFAULT_TIMEOUT_MS,
  LLM_MODEL_FALLBACKS,
  LLM_PROVIDERS,
  configStatus,
  loadConfig,
  normalizeLlmProvider,
  providerSetup,
  readinessSummary,
  status,
};
