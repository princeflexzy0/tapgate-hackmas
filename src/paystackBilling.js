'use strict';

/**
 * GENESIS' own Paystack billing: subscriptions + one-time credit packs.
 *
 * Money rules enforced here:
 * - Checkout amounts always come from the server catalog (src/scale.js),
 *   never from the browser. Currency is NGN: an international/dollar card
 *   is charged the naira amount and the customer's bank converts it, while
 *   settlement lands in Princeflexzy's Nigerian account. No USD checkout,
 *   no domiciliary account needed.
 * - Value is granted only after Paystack itself confirms success, either
 *   through the signed webhook or the server-side verify endpoint, and
 *   only when reference, amount, currency and customer email match the
 *   server-created intent.
 * - Fulfillment is idempotent by transaction reference: webhook + callback
 *   verify + retries can never grant credits twice.
 * - Secrets are read from env and used only in Authorization headers /
 *   webhook HMAC. Nothing returned here contains a secret value, and the
 *   subscription email_token is stored server-side only (never serialised
 *   to the browser) because Paystack requires it to cancel a subscription.
 */

const crypto = require('node:crypto');
const scale = require('./scale');
const geoPricing = require('./geoPricing');

const PAYSTACK_API = 'https://api.paystack.co';
const CURRENCY = 'NGN';
const PLAN_ENV = {
  personal: 'PAYSTACK_PLAN_PERSONAL',
  pro: 'PAYSTACK_PLAN_PRO',
  team: 'PAYSTACK_PLAN_TEAM',
};

function clean(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function secretKey(env = process.env) {
  return clean((env || {}).PAYSTACK_SECRET_KEY);
}

function keyMode(env = process.env) {
  const key = secretKey(env);
  if (!key) return 'unconfigured';
  if (/^sk_test_/.test(key)) return 'test';
  if (/^sk_live_/.test(key)) return 'live';
  return 'unknown';
}

const MODE_LABELS = Object.freeze({
  test: 'Test mode — no real money moves',
  live: 'Live mode — real money moves',
  unknown: 'Mode unknown — check the key prefix (sk_test_ / sk_live_)',
  unconfigured: 'Not configured',
});

/** Secret-free status for UI/API display. */
function billingStatus(env = process.env) {
  const mode = keyMode(env);
  return {
    provider: 'paystack',
    configured: Boolean(secretKey(env)),
    secretKeyConfigured: Boolean(secretKey(env)),
    mode,
    testMode: mode === 'test',
    liveMode: mode === 'live',
    label: MODE_LABELS[mode],
    currency: CURRENCY,
    planCodesConfigured: Object.fromEntries(
      Object.entries(PLAN_ENV).map(([id, name]) => [id, Boolean(clean((env || {})[name]))]),
    ),
    webhookPath: '/webhooks/paystack',
    note: 'Paystack only, card payment. Nigeria sees naira prices; outside Nigeria sees US dollar prices and card-only checkout. Settlement lands in naira.',
  };
}

/** Server catalog lookup. Returns null for free/unknown selections. */
function catalogItem({ planId, packId } = {}) {
  if (packId) {
    const pack = scale.CREDIT_PACKS.find((p) => p.id === packId);
    if (!pack) return null;
    return {
      kind: 'credit_pack',
      itemId: pack.id,
      name: `GENESIS ${pack.credits.toLocaleString()} credits`,
      amountMinor: pack.priceNgn * 100,
      currency: CURRENCY,
      priceNgn: pack.priceNgn,
      priceUsd: pack.priceUsd,
      credits: pack.credits,
      planId: null,
      recurring: false,
    };
  }
  const plan = scale.PLANS.find((p) => p.id === planId);
  if (!plan || plan.id === 'free') return null;
  return {
    kind: 'subscription',
    itemId: plan.id,
    name: `GENESIS ${plan.name} Monthly`,
    amountMinor: plan.priceNgn * 100,
    currency: CURRENCY,
    priceNgn: plan.priceNgn,
    priceUsd: plan.priceUsd,
    credits: plan.monthlyCredits,
    planId: plan.id,
    recurring: true,
  };
}

function userKeyForEmail(email) {
  return 'u_' + crypto.createHash('sha256')
    .update(String(email || '').trim().toLowerCase()).digest('hex').slice(0, 24);
}

function newReference() {
  return `gen_${Date.now().toString(36)}_${crypto.randomBytes(9).toString('hex')}`;
}

/** Ensure the billing maps exist on the persisted state object. */
function billingStore(state) {
  if (!state.genesis) state.genesis = { apps: [], activeId: null, waitlist: [], users: {}, sessions: {} };
  const g = state.genesis;
  if (!g.users) g.users = {};
  if (!g.billingTransactions) g.billingTransactions = {};
  if (!g.paystackPlans) g.paystackPlans = {};
  if (!g.paystackSubscriptions) g.paystackSubscriptions = {};
  return g;
}

function libraryFor(state, userKey, email) {
  const g = billingStore(state);
  if (!g.users[userKey]) g.users[userKey] = { apps: [], activeId: null, name: '', email: email || '' };
  if (email && !g.users[userKey].email) g.users[userKey].email = email;
  return g.users[userKey];
}

async function paystackRequest(pathname, { method = 'GET', body, env = process.env, fetchImpl } = {}) {
  const key = secretKey(env);
  if (!key) {
    const error = new Error('Paystack is not configured — set PAYSTACK_SECRET_KEY in the deployment');
    error.code = 'setup_required';
    error.missing = ['PAYSTACK_SECRET_KEY'];
    throw error;
  }
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new TypeError('fetchImpl must be a function');
  const response = await doFetch(`${PAYSTACK_API}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response || !response.ok || !data || data.status === false) {
    const status = response && Number.isInteger(response.status) ? response.status : null;
    const error = new Error(`Paystack request failed${status ? ` (HTTP ${status})` : ''}`);
    error.code = 'provider_error';
    error.provider = 'paystack';
    error.status = status;
    throw error;
  }
  return data.data;
}

function planMatches(plan, item) {
  return Boolean(plan)
    && clean(plan.plan_code)
    && clean(plan.name) === item.name
    && Number(plan.amount) === item.amountMinor
    && clean(plan.interval) === 'monthly'
    && (clean(plan.currency) || CURRENCY) === CURRENCY
    && !plan.is_deleted
    && !plan.is_archived;
}

/**
 * Resolve the Paystack plan code for a GENESIS plan: explicit env code
 * first, then the code cached in state for this key mode, then an exact
 * existing plan on the account, otherwise create it. Test and live modes
 * cache separately because plan codes differ between them.
 */
async function ensurePaystackPlan({ item, state, env = process.env, fetchImpl } = {}) {
  if (!item || !item.recurring) return null;
  const fromEnv = clean((env || {})[PLAN_ENV[item.planId]]);
  if (fromEnv) return fromEnv;
  const g = billingStore(state);
  const mode = keyMode(env);
  if (!g.paystackPlans[mode]) g.paystackPlans[mode] = {};
  const cached = clean(g.paystackPlans[mode][item.planId]);
  if (cached) return cached;

  const listed = await paystackRequest('/plan?perPage=100&page=1', { env, fetchImpl });
  const existing = (Array.isArray(listed) ? listed : []).find((plan) => planMatches(plan, item));
  if (existing) {
    g.paystackPlans[mode][item.planId] = existing.plan_code;
    return existing.plan_code;
  }
  const created = await paystackRequest('/plan', {
    method: 'POST',
    env,
    fetchImpl,
    body: {
      name: item.name,
      interval: 'monthly',
      amount: item.amountMinor,
      currency: CURRENCY,
      description: `GENESIS ${scale.planById(item.planId).name} plan — ${item.credits.toLocaleString()} credits every month.`,
    },
  });
  if (!created || !clean(created.plan_code)) {
    const error = new Error('Paystack plan creation returned no plan code');
    error.code = 'provider_error';
    throw error;
  }
  g.paystackPlans[mode][item.planId] = created.plan_code;
  return created.plan_code;
}

/**
 * Create a server intent + Paystack hosted checkout. The caller persists
 * `state` (the intent must exist before the customer can pay, so webhook
 * and callback verification can match against it).
 */
async function initializeBillingCheckout({
  state, userKey, email, planId, packId, callbackUrl, geo, env = process.env, fetchImpl,
} = {}) {
  const item = catalogItem({ planId, packId });
  if (!item) {
    const error = new Error('Choose a paid plan or a credit pack');
    error.code = 'invalid_item';
    throw error;
  }
  const customerEmail = clean(email)?.toLowerCase();
  if (!customerEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(customerEmail)) {
    const error = new Error('A valid account email is required for Paystack checkout');
    error.code = 'invalid_email';
    throw error;
  }
  const pricing = geo && geo.displayCurrency ? geo : geoPricing.pricingForCountry(geo?.country);
  const status = billingStatus(env);
  if (!status.configured) {
    return {
      status: 'setup_required',
      setupRequired: true,
      provider: 'paystack',
      missing: ['PAYSTACK_SECRET_KEY'],
      mode: status.mode,
      testMode: status.testMode,
      modeLabel: status.label,
      item,
      country: pricing.country,
      displayCurrency: pricing.displayCurrency,
      displayPrice: pricing.displayCurrency === 'NGN' ? item.priceNgn : item.priceUsd,
      channels: ['card'],
      cardOnly: true,
      checkoutUrl: null,
      note: 'Set PAYSTACK_SECRET_KEY (sk_test_ first) in Railway Variables to enable Paystack checkout. No charge was created.',
    };
  }

  const g = billingStore(state);
  const reference = newReference();
  const planCode = item.recurring
    ? await ensurePaystackPlan({ item, state, env, fetchImpl })
    : null;
  const intent = {
    reference,
    userKey,
    email: customerEmail,
    kind: item.kind,
    itemId: item.itemId,
    planId: item.planId,
    credits: item.credits,
    amountMinor: item.amountMinor,
    currency: item.currency,
    recurring: item.recurring,
    country: pricing.country,
    displayCurrency: pricing.displayCurrency,
    displayPrice: pricing.displayCurrency === 'NGN' ? item.priceNgn : item.priceUsd,
    channels: ['card'],
    planCode: planCode || null,
    mode: status.mode,
    status: 'pending',
    createdAt: new Date().toISOString(),
    fulfilledAt: null,
  };
  g.billingTransactions[reference] = intent;

  let data;
  try {
    data = await paystackRequest('/transaction/initialize', {
      method: 'POST',
      env,
      fetchImpl,
      body: {
        email: customerEmail,
        amount: item.amountMinor,
        currency: item.currency,
        reference,
        ...(callbackUrl ? { callback_url: callbackUrl } : {}),
        ...(planCode ? { plan: planCode } : {}),
        channels: ['card'],
        metadata: {
          genesis_billing: true,
          kind: item.kind,
          item_id: item.itemId,
          plan_id: item.planId || '',
          credits: item.credits,
          user_key: userKey,
          country: pricing.country || '',
          display_currency: pricing.displayCurrency,
          card_only: true,
        },
      },
    });
  } catch (error) {
    intent.status = 'initialize_failed';
    intent.failedAt = new Date().toISOString();
    throw error;
  }
  const checkoutUrl = clean(data && data.authorization_url);
  if (!checkoutUrl) {
    intent.status = 'initialize_failed';
    const error = new Error('Paystack checkout returned no authorization URL');
    error.code = 'provider_error';
    throw error;
  }
  intent.accessCode = clean(data.access_code) || null;
  intent.status = 'initialized';
  return {
    status: 'created',
    setupRequired: false,
    provider: 'paystack',
    reference,
    checkoutUrl,
    url: checkoutUrl,
    item,
    amountMinor: item.amountMinor,
    currency: item.currency,
    recurring: item.recurring,
    country: pricing.country,
    displayCurrency: pricing.displayCurrency,
    displayPrice: pricing.displayCurrency === 'NGN' ? item.priceNgn : item.priceUsd,
    channels: ['card'],
    cardOnly: true,
    mode: status.mode,
    testMode: status.testMode,
    modeLabel: status.label,
    note: status.testMode
      ? 'Paystack test checkout — no real money moves. Value is granted only after Paystack confirms success.'
      : (pricing.displayCurrency === 'NGN'
        ? 'Paystack card checkout in naira; settlement lands in naira.'
        : 'Paystack card-only checkout in US dollars — your card is charged the dollar equivalent and GENESIS settles in naira.'),
  };
}

async function verifyTransaction(reference, { env = process.env, fetchImpl } = {}) {
  const ref = clean(reference);
  if (!ref || !/^[A-Za-z0-9._=-]+$/.test(ref)) {
    const error = new Error('A valid Paystack transaction reference is required');
    error.code = 'invalid_reference';
    throw error;
  }
  return paystackRequest(`/transaction/verify/${encodeURIComponent(ref)}`, { env, fetchImpl });
}

/** HMAC-SHA512 over the raw body, compared in constant time. */
function verifyWebhookSignature(rawBody, signature, env = process.env) {
  const key = secretKey(env);
  const provided = clean(signature)?.toLowerCase();
  if (!key || !provided || !Buffer.isBuffer(rawBody)) return false;
  const expected = crypto.createHmac('sha512', key).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseMetadata(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function planIdForCode(state, planCode, env = process.env) {
  const code = clean(planCode);
  if (!code) return null;
  for (const [planId, name] of Object.entries(PLAN_ENV)) {
    if (clean((env || {})[name]) === code) return planId;
  }
  const g = billingStore(state);
  for (const byPlan of Object.values(g.paystackPlans)) {
    for (const [planId, cached] of Object.entries(byPlan || {})) {
      if (cached === code) return planId;
    }
  }
  return null;
}

function planCodeFromTransaction(tx) {
  const candidates = [tx?.plan, tx?.plan_object, tx?.subscription?.plan, tx?.subscription_object?.plan];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && clean(candidate)) return candidate;
    if (candidate && typeof candidate === 'object' && clean(candidate.plan_code)) {
      return candidate.plan_code;
    }
  }
  return null;
}

function subscriptionCodeFrom(value) {
  if (typeof value === 'string') return clean(value) || null;
  if (value && typeof value === 'object') return clean(value.subscription_code) || null;
  return null;
}

function grantCredits(lib, { action, credits, reference, note }) {
  const billing = scale.ensureBilling(lib);
  billing.balance += credits;
  const entry = {
    action,
    credits,
    balance: billing.balance,
    reference,
    provider: 'paystack',
    at: new Date().toISOString(),
    note,
  };
  billing.ledger = [...billing.ledger, entry].slice(-100);
  return entry;
}

/**
 * Fulfill one Paystack-confirmed successful transaction exactly once.
 * `tx` must come from the signed webhook payload or the verify endpoint —
 * never from the browser. Returns a secret-free outcome.
 */
function applySuccessfulTransaction(state, tx, { env = process.env, source = 'webhook' } = {}) {
  const g = billingStore(state);
  const reference = clean(tx?.reference);
  if (!reference) return { ok: false, reason: 'missing_reference' };
  if (clean(tx?.status) !== 'success') return { ok: false, reason: 'not_successful', reference };

  const intent = g.billingTransactions[reference] || null;
  if (intent && intent.status === 'fulfilled') {
    return { ok: true, duplicate: true, reference, kind: intent.kind, itemId: intent.itemId };
  }
  // A renewal has no server intent (Paystack created the reference), but a
  // reference we already fulfilled is recorded as a fulfilled intent.
  const metadata = parseMetadata(tx.metadata);
  const customerEmail = clean(tx.customer?.email)?.toLowerCase() || null;

  let item = null;
  let userKey = null;
  let email = customerEmail;
  if (intent) {
    item = catalogItem(intent.kind === 'credit_pack'
      ? { packId: intent.itemId }
      : { planId: intent.planId });
    userKey = intent.userKey;
    email = intent.email;
    if (!item || item.amountMinor !== intent.amountMinor || item.credits !== intent.credits) {
      return { ok: false, reason: 'catalog_mismatch', reference };
    }
    if (customerEmail && customerEmail !== intent.email) {
      return { ok: false, reason: 'customer_mismatch', reference };
    }
    if (metadata.user_key && metadata.user_key !== intent.userKey) {
      return { ok: false, reason: 'metadata_mismatch', reference };
    }
    if (metadata.item_id && metadata.item_id !== intent.itemId) {
      return { ok: false, reason: 'metadata_mismatch', reference };
    }
  } else {
    // Renewal charge: identify the plan by plan code, the customer by the
    // subscription map first and then by account email.
    const planCode = planCodeFromTransaction(tx);
    const planId = planIdForCode(state, planCode, env)
      || (metadata.plan_id && scale.PLANS.some((p) => p.id === metadata.plan_id && p.id !== 'free')
        ? metadata.plan_id
        : null);
    if (!planId) return { ok: false, reason: 'unknown_transaction', reference };
    item = catalogItem({ planId });
    const subCode = subscriptionCodeFrom(tx.subscription) || subscriptionCodeFrom(tx.subscription_object);
    const mapped = subCode ? g.paystackSubscriptions[subCode] : null;
    userKey = mapped?.userKey || clean(metadata.user_key)
      || (customerEmail ? userKeyForEmail(customerEmail) : null);
    email = mapped?.email || customerEmail;
    if (!userKey) return { ok: false, reason: 'unknown_customer', reference };
  }

  if (Number(tx.amount) !== item.amountMinor) {
    return { ok: false, reason: 'amount_mismatch', reference, expectedAmountMinor: item.amountMinor };
  }
  if ((clean(tx.currency) || CURRENCY) !== item.currency) {
    return { ok: false, reason: 'currency_mismatch', reference };
  }

  const lib = libraryFor(state, userKey, email);
  const billing = scale.ensureBilling(lib);
  const now = new Date().toISOString();
  let entry;
  if (item.kind === 'subscription') {
    billing.plan = item.planId;
    billing.period = now.slice(0, 7);
    billing.subscription = {
      ...(billing.subscription || {}),
      provider: 'paystack',
      planId: item.planId,
      status: 'active',
      lastReference: reference,
      lastPaidAt: now,
      nextPaymentDate: clean(tx.next_payment_date)
        || clean(tx.plan?.next_payment_date)
        || billing.subscription?.nextPaymentDate
        || null,
    };
    entry = grantCredits(lib, {
      action: `subscription:${item.planId}`,
      credits: item.credits,
      reference,
      note: `${scale.planById(item.planId).name} monthly credits via Paystack`,
    });
  } else {
    entry = grantCredits(lib, {
      action: `credit_pack:${item.itemId}`,
      credits: item.credits,
      reference,
      note: `${item.credits.toLocaleString()} credits via Paystack`,
    });
  }

  g.billingTransactions[reference] = {
    ...(intent || {
      reference,
      userKey,
      email,
      kind: item.kind,
      itemId: item.itemId,
      planId: item.planId,
      credits: item.credits,
      amountMinor: item.amountMinor,
      currency: item.currency,
      recurring: item.recurring,
      mode: keyMode(env),
      createdAt: now,
      renewal: true,
    }),
    status: 'fulfilled',
    fulfilledAt: now,
    fulfilledVia: source,
    customerCode: clean(tx.customer?.customer_code) || intent?.customerCode || null,
  };
  return {
    ok: true,
    duplicate: false,
    reference,
    kind: item.kind,
    itemId: item.itemId,
    planId: item.planId,
    creditsGranted: item.credits,
    balance: entry.balance,
    userKey,
  };
}

function subscriptionRecord(state, data, env) {
  const g = billingStore(state);
  const code = subscriptionCodeFrom(data?.subscription_code) || subscriptionCodeFrom(data?.subscription);
  if (!code) return null;
  const customerEmail = clean(data.customer?.email)?.toLowerCase() || null;
  const planCode = clean(data.plan?.plan_code) || planCodeFromTransaction(data);
  const planId = planIdForCode(state, planCode, env)
    || scale.PLANS.find((p) => p.id !== 'free' && data.plan?.name === `GENESIS ${p.name} Monthly`)?.id
    || null;
  const existing = g.paystackSubscriptions[code] || {};
  const record = {
    ...existing,
    subscriptionCode: code,
    userKey: existing.userKey || (customerEmail ? userKeyForEmail(customerEmail) : null),
    email: existing.email || customerEmail,
    customerCode: clean(data.customer?.customer_code) || existing.customerCode || null,
    planId: planId || existing.planId || null,
    planCode: planCode || existing.planCode || null,
    // Server-only: required by Paystack to disable/enable. Never exposed
    // through billingState or any API response.
    emailToken: clean(data.email_token) || existing.emailToken || null,
    nextPaymentDate: clean(data.next_payment_date) || existing.nextPaymentDate || null,
    updatedAt: new Date().toISOString(),
  };
  g.paystackSubscriptions[code] = record;
  return record;
}

function syncUserSubscription(state, record, status) {
  if (!record?.userKey) return;
  const lib = libraryFor(state, record.userKey, record.email);
  const billing = scale.ensureBilling(lib);
  billing.subscription = {
    ...(billing.subscription || {}),
    provider: 'paystack',
    planId: record.planId || billing.subscription?.planId || billing.plan,
    status,
    subscriptionCode: record.subscriptionCode,
    customerCode: record.customerCode,
    nextPaymentDate: record.nextPaymentDate,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Apply one signature-verified Paystack webhook event. Credits are granted
 * only on charge.success; lifecycle events only sync subscription status.
 */
function applyWebhookEvent(state, payload, { env = process.env } = {}) {
  const event = clean(payload?.event);
  const data = payload?.data || {};
  if (!event) return { ok: false, reason: 'missing_event' };

  if (event === 'charge.success') {
    return { event, ...applySuccessfulTransaction(state, data, { env, source: 'webhook' }) };
  }
  if (event === 'subscription.create') {
    const record = subscriptionRecord(state, data, env);
    if (!record) return { ok: false, event, reason: 'missing_subscription_code' };
    record.status = 'active';
    syncUserSubscription(state, record, 'active');
    return { ok: true, event, subscriptionCode: record.subscriptionCode, planId: record.planId };
  }
  if (event === 'invoice.create' || event === 'invoice.update' || event === 'invoice.payment_failed') {
    const record = subscriptionRecord(state, data.subscription || data, env);
    if (!record) return { ok: true, event, ignored: true };
    const status = event === 'invoice.payment_failed' ? 'past_due' : 'active';
    record.status = status;
    syncUserSubscription(state, record, status);
    return { ok: true, event, subscriptionCode: record.subscriptionCode, status };
  }
  if (event === 'subscription.not_renew') {
    const record = subscriptionRecord(state, data, env);
    if (!record) return { ok: true, event, ignored: true };
    record.status = 'non_renewing';
    syncUserSubscription(state, record, 'non_renewing');
    return { ok: true, event, subscriptionCode: record.subscriptionCode, status: 'non_renewing' };
  }
  if (event === 'subscription.disable') {
    const record = subscriptionRecord(state, data, env);
    if (!record) return { ok: true, event, ignored: true };
    record.status = 'disabled';
    syncUserSubscription(state, record, 'disabled');
    if (record.userKey) {
      const lib = libraryFor(state, record.userKey, record.email);
      const billing = scale.ensureBilling(lib);
      // Access ends when Paystack disables the subscription. Purchased
      // credit-pack balance is kept; only the plan tier drops to Free.
      if (billing.subscription?.subscriptionCode === record.subscriptionCode) {
        billing.plan = 'free';
      }
    }
    return { ok: true, event, subscriptionCode: record.subscriptionCode, status: 'disabled' };
  }
  return { ok: true, event, ignored: true };
}

/** Cancel auto-renewal. Access continues until Paystack disables it. */
async function cancelSubscription({ state, userKey, env = process.env, fetchImpl } = {}) {
  const g = billingStore(state);
  const lib = libraryFor(state, userKey);
  const billing = scale.ensureBilling(lib);
  const code = clean(billing.subscription?.subscriptionCode);
  const record = code ? g.paystackSubscriptions[code] : null;
  if (!code || !record?.emailToken) {
    return {
      status: 'not_found',
      note: 'No cancellable Paystack subscription is recorded for this account yet. If you just subscribed, wait for the Paystack confirmation, then try again.',
    };
  }
  if (record.userKey && record.userKey !== userKey) {
    const error = new Error('Subscription does not belong to this account');
    error.code = 'forbidden';
    throw error;
  }
  await paystackRequest('/subscription/disable', {
    method: 'POST',
    env,
    fetchImpl,
    body: { code, token: record.emailToken },
  });
  record.status = 'non_renewing';
  record.updatedAt = new Date().toISOString();
  syncUserSubscription(state, record, 'non_renewing');
  return {
    status: 'non_renewing',
    subscriptionCode: code,
    nextPaymentDate: record.nextPaymentDate,
    note: 'Auto-renewal cancelled. Your plan stays active until the end of the paid period.',
  };
}

module.exports = {
  CURRENCY,
  PLAN_ENV,
  applySuccessfulTransaction,
  applyWebhookEvent,
  billingStatus,
  billingStore,
  cancelSubscription,
  catalogItem,
  ensurePaystackPlan,
  initializeBillingCheckout,
  keyMode,
  newReference,
  paystackRequest,
  userKeyForEmail,
  verifyTransaction,
  verifyWebhookSignature,
};
