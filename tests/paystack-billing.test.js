'use strict';
/* GENESIS billing is Paystack only: server catalog, NGN checkout,
   signed webhook / verify fulfillment, idempotent credit grants. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const billing = require('../src/paystackBilling');
const scale = require('../src/scale');

const SECRET = 'sk_test_fake_do_not_expose';
const ENV = { PAYSTACK_SECRET_KEY: SECRET };
const EMAIL = 'ada@example.com';

function fakeResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}
function captureFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null });
    return handler(String(url), init, calls.length);
  };
  return { calls, fetchImpl };
}
function freshState(email = EMAIL) {
  const state = { genesis: { apps: [], activeId: null, waitlist: [], users: {}, sessions: {} } };
  const userKey = billing.userKeyForEmail(email);
  const lib = { apps: [], activeId: null, name: 'Ada', email };
  state.genesis.users[userKey] = lib;
  scale.ensureBilling(lib);
  return { state, userKey, lib };
}
function successTx(reference, amount, extra = {}) {
  return {
    reference,
    status: 'success',
    amount,
    currency: 'NGN',
    customer: { email: EMAIL, customer_code: 'CUS_test' },
    metadata: {},
    ...extra,
  };
}

test('catalog is server-priced in NGN; free/unknown are not checkout items', () => {
  assert.deepEqual(
    ['personal', 'pro', 'team'].map((planId) => {
      const item = billing.catalogItem({ planId });
      return [item.amountMinor, item.credits, item.currency, item.recurring];
    }),
    [[1_500_000, 500, 'NGN', true], [3_000_000, 1_500, 'NGN', true], [9_900_000, 6_000, 'NGN', true]],
  );
  assert.deepEqual(
    ['starter', 'creator', 'studio'].map((packId) => {
      const item = billing.catalogItem({ packId });
      return [item.amountMinor, item.credits, item.recurring];
    }),
    [[500_000, 250, false], [1_500_000, 1_000, false], [4_900_000, 4_000, false]],
  );
  assert.equal(billing.catalogItem({ planId: 'free' }), null);
  assert.equal(billing.catalogItem({ planId: 'nope' }), null);
  assert.equal(billing.catalogItem({ packId: 'nope' }), null);

  const status = billing.billingStatus(ENV);
  assert.equal(status.provider, 'paystack');
  assert.equal(status.mode, 'test');
  assert.equal(status.testMode, true);
  assert.equal(status.webhookPath, '/webhooks/paystack');
  assert.equal(JSON.stringify(status).includes(SECRET), false);
  assert.equal(billing.keyMode({ PAYSTACK_SECRET_KEY: 'sk_live_x' }), 'live');
  assert.equal(billing.keyMode({}), 'unconfigured');
  assert.deepEqual(scale.billingRails().map((r) => r.id), ['paystack']);
});

test('checkout without the secret is labelled setup_required and never calls Paystack', async () => {
  const { state, userKey } = freshState();
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({}));
  const out = await billing.initializeBillingCheckout({
    state, userKey, email: EMAIL, planId: 'personal', env: {}, fetchImpl,
  });
  assert.equal(out.status, 'setup_required');
  assert.deepEqual(out.missing, ['PAYSTACK_SECRET_KEY']);
  assert.equal(out.checkoutUrl, null);
  assert.equal(calls.length, 0);
  await assert.rejects(
    billing.initializeBillingCheckout({ state, userKey, email: EMAIL, planId: 'free', env: ENV, fetchImpl }),
    /paid plan or a credit pack/,
  );
  await assert.rejects(
    billing.initializeBillingCheckout({ state, userKey, email: 'not-an-email', packId: 'starter', env: ENV, fetchImpl }),
    /valid account email/,
  );
});

test('plan resolution: env code, exact existing plan, create + per-mode cache', async () => {
  const item = billing.catalogItem({ planId: 'pro' });
  const { state } = freshState();

  const envFetch = captureFetch(async () => fakeResponse({ status: true, data: [] }));
  assert.equal(await billing.ensurePaystackPlan({
    item, state, env: { ...ENV, PAYSTACK_PLAN_PRO: 'PLN_from_env' }, fetchImpl: envFetch.fetchImpl,
  }), 'PLN_from_env');
  assert.equal(envFetch.calls.length, 0);

  const listFetch = captureFetch(async () => fakeResponse({
    status: true,
    data: [
      { plan_code: 'PLN_wrong_amount', name: item.name, amount: 1, interval: 'monthly', currency: 'NGN' },
      { plan_code: 'PLN_existing', name: item.name, amount: item.amountMinor, interval: 'monthly', currency: 'NGN' },
    ],
  }));
  assert.equal(await billing.ensurePaystackPlan({ item, state, env: ENV, fetchImpl: listFetch.fetchImpl }), 'PLN_existing');
  assert.equal(state.genesis.paystackPlans.test.pro, 'PLN_existing');

  // Cached code is reused without another API call.
  const cachedFetch = captureFetch(async () => fakeResponse({ status: true, data: [] }));
  assert.equal(await billing.ensurePaystackPlan({ item, state, env: ENV, fetchImpl: cachedFetch.fetchImpl }), 'PLN_existing');
  assert.equal(cachedFetch.calls.length, 0);

  const fresh = freshState();
  const createFetch = captureFetch(async (url) => (url.includes('/plan?')
    ? fakeResponse({ status: true, data: [] })
    : fakeResponse({ status: true, data: { plan_code: 'PLN_created' } })));
  assert.equal(await billing.ensurePaystackPlan({
    item, state: fresh.state, env: ENV, fetchImpl: createFetch.fetchImpl,
  }), 'PLN_created');
  assert.equal(createFetch.calls.length, 2);
  assert.deepEqual(createFetch.calls[1].body, {
    name: 'GENESIS Pro Monthly',
    interval: 'monthly',
    amount: 3_000_000,
    currency: 'NGN',
    description: 'GENESIS Pro plan — 1,500 credits every month.',
  });
  assert.equal(createFetch.calls[1].init.headers.Authorization, `Bearer ${SECRET}`);
});

test('initialize subscription + credit pack: server intent, NGN payload, card channel for plans', async () => {
  const { state, userKey } = freshState();
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({
    status: true,
    data: { authorization_url: 'https://checkout.paystack.com/test123', access_code: 'test123' },
  }));
  const sub = await billing.initializeBillingCheckout({
    state, userKey, email: EMAIL, planId: 'personal',
    callbackUrl: 'https://genesis.example/app?billing=paystack',
    env: { ...ENV, PAYSTACK_PLAN_PERSONAL: 'PLN_personal' }, fetchImpl,
  });
  assert.equal(sub.status, 'created');
  assert.equal(sub.testMode, true);
  assert.match(sub.reference, /^gen_/);
  const payload = calls[0].body;
  assert.equal(calls[0].url, 'https://api.paystack.co/transaction/initialize');
  assert.equal(payload.amount, 1_500_000);
  assert.equal(payload.currency, 'NGN');
  assert.equal(payload.plan, 'PLN_personal');
  assert.deepEqual(payload.channels, ['card']);
  assert.equal(payload.metadata.genesis_billing, true);
  assert.equal(payload.metadata.user_key, userKey);
  const intent = state.genesis.billingTransactions[sub.reference];
  assert.equal(intent.status, 'initialized');
  assert.equal(intent.amountMinor, 1_500_000);
  assert.equal(JSON.stringify(sub).includes(SECRET), false);

  const pack = await billing.initializeBillingCheckout({
    state, userKey, email: EMAIL, packId: 'starter', env: ENV, fetchImpl,
  });
  assert.equal(pack.item.credits, 250);
  assert.equal(calls[1].body.amount, 500_000);
  assert.equal(calls[1].body.plan, undefined);
  assert.deepEqual(calls[1].body.channels, ['card']); // credit packs card-only too
});

test('webhook signature is HMAC-SHA512 over the raw body', () => {
  const raw = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference: 'gen_x' } }));
  const good = crypto.createHmac('sha512', SECRET).update(raw).digest('hex');
  assert.equal(billing.verifyWebhookSignature(raw, good, ENV), true);
  assert.equal(billing.verifyWebhookSignature(raw, 'deadbeef', ENV), false);
  assert.equal(billing.verifyWebhookSignature(Buffer.from('{}'), good, ENV), false);
  assert.equal(billing.verifyWebhookSignature(raw, good, {}), false);
  assert.equal(billing.verifyWebhookSignature(raw, undefined, ENV), false);
});

test('successful subscription + pack grant exactly once across webhook and verify', async () => {
  const { state, userKey, lib } = freshState();
  const { fetchImpl } = captureFetch(async () => fakeResponse({
    status: true, data: { authorization_url: 'https://checkout.paystack.com/x', access_code: 'x' },
  }));
  const sub = await billing.initializeBillingCheckout({
    state, userKey, email: EMAIL, planId: 'personal',
    env: { ...ENV, PAYSTACK_PLAN_PERSONAL: 'PLN_personal' }, fetchImpl,
  });
  const tx = successTx(sub.reference, 1_500_000, {
    metadata: { user_key: userKey, item_id: 'personal' },
  });
  const first = billing.applyWebhookEvent(state, { event: 'charge.success', data: tx }, { env: ENV });
  assert.equal(first.ok, true);
  assert.equal(first.creditsGranted, 500);
  assert.equal(lib.billing.plan, 'personal');
  assert.equal(lib.billing.balance, 530);
  assert.equal(lib.billing.subscription.status, 'active');

  const duplicate = billing.applySuccessfulTransaction(state, tx, { env: ENV, source: 'verify' });
  assert.equal(duplicate.duplicate, true);
  assert.equal(lib.billing.balance, 530);

  const pack = await billing.initializeBillingCheckout({
    state, userKey, email: EMAIL, packId: 'creator', env: ENV, fetchImpl,
  });
  const packTx = successTx(pack.reference, 1_500_000, {
    metadata: { user_key: userKey, item_id: 'creator' },
  });
  assert.equal(billing.applySuccessfulTransaction(state, packTx, { env: ENV }).creditsGranted, 1_000);
  assert.equal(lib.billing.balance, 1_530);
  assert.equal(billing.applySuccessfulTransaction(state, packTx, { env: ENV }).duplicate, true);
  assert.equal(lib.billing.balance, 1_530);
});

test('mismatched or unconfirmed transactions grant nothing', async () => {
  const { state, userKey, lib } = freshState();
  const { fetchImpl } = captureFetch(async () => fakeResponse({
    status: true, data: { authorization_url: 'https://checkout.paystack.com/x', access_code: 'x' },
  }));
  const pack = await billing.initializeBillingCheckout({
    state, userKey, email: EMAIL, packId: 'starter', env: ENV, fetchImpl,
  });
  const base = { metadata: { user_key: userKey, item_id: 'starter' } };
  const cases = [
    [successTx(pack.reference, 499_999, base), 'amount_mismatch'],
    [successTx(pack.reference, 500_000, { ...base, currency: 'USD' }), 'currency_mismatch'],
    [successTx(pack.reference, 500_000, { ...base, customer: { email: 'other@example.com' } }), 'customer_mismatch'],
    [successTx(pack.reference, 500_000, { metadata: { user_key: 'u_someone_else', item_id: 'starter' } }), 'metadata_mismatch'],
    [successTx(pack.reference, 500_000, { ...base, status: 'failed' }), 'not_successful'],
    [successTx('gen_unknown_reference', 500_000, base), 'unknown_transaction'],
  ];
  for (const [tx, reason] of cases) {
    const out = billing.applySuccessfulTransaction(state, tx, { env: ENV });
    assert.equal(out.ok, false, reason);
    assert.equal(out.reason, reason);
  }
  assert.equal(lib.billing.balance, 30);
  assert.equal(lib.billing.plan, 'free');
});

test('renewal charge without an intent grants monthly credits once', () => {
  const { state, userKey, lib } = freshState();
  billing.billingStore(state);
  state.genesis.paystackPlans = { test: { pro: 'PLN_pro' } };
  state.genesis.paystackSubscriptions = {
    SUB_1: { subscriptionCode: 'SUB_1', userKey, email: EMAIL, planId: 'pro', planCode: 'PLN_pro', emailToken: 'tok' },
  };
  const tx = successTx('renewal_ref_1', 3_000_000, { plan: 'PLN_pro', subscription: 'SUB_1' });
  const out = billing.applyWebhookEvent(state, { event: 'charge.success', data: tx }, { env: ENV });
  assert.equal(out.ok, true);
  assert.equal(out.creditsGranted, 1_500);
  assert.equal(lib.billing.plan, 'pro');
  assert.equal(lib.billing.balance, 1_530);
  assert.equal(billing.applyWebhookEvent(state, { event: 'charge.success', data: tx }, { env: ENV }).duplicate, true);
  assert.equal(lib.billing.balance, 1_530);
});

test('lifecycle events sync status, never grant, disable drops to Free keeping pack balance', () => {
  const { state, lib } = freshState();
  billing.billingStore(state);
  state.genesis.paystackPlans = { test: { pro: 'PLN_pro' } };
  const data = {
    subscription_code: 'SUB_1',
    email_token: 'email_token_do_not_expose',
    next_payment_date: '2027-01-28T00:00:00.000Z',
    customer: { email: EMAIL, customer_code: 'CUS_test' },
    plan: { plan_code: 'PLN_pro', name: 'GENESIS Pro Monthly' },
  };
  const created = billing.applyWebhookEvent(state, { event: 'subscription.create', data }, { env: ENV });
  assert.equal(created.ok, true);
  assert.equal(lib.billing.balance, 30); // no grant on create
  assert.equal(lib.billing.subscription.status, 'active');
  assert.equal(JSON.stringify(scale.billingState(lib)).includes('email_token_do_not_expose'), false);

  lib.billing.plan = 'pro';
  lib.billing.balance = 1_800;
  const failed = billing.applyWebhookEvent(state, {
    event: 'invoice.payment_failed', data: { subscription: data },
  }, { env: ENV });
  assert.equal(failed.status, 'past_due');
  assert.equal(lib.billing.subscription.status, 'past_due');

  assert.equal(billing.applyWebhookEvent(state, { event: 'subscription.not_renew', data }, { env: ENV }).status, 'non_renewing');
  assert.equal(lib.billing.plan, 'pro'); // access until period end

  assert.equal(billing.applyWebhookEvent(state, { event: 'subscription.disable', data }, { env: ENV }).status, 'disabled');
  assert.equal(lib.billing.plan, 'free');
  assert.equal(lib.billing.balance, 1_800); // purchased balance kept

  assert.deepEqual(
    billing.applyWebhookEvent(state, { event: 'transfer.success', data: {} }, { env: ENV }),
    { ok: true, event: 'transfer.success', ignored: true },
  );
});

test('cancel auto-renewal posts code + server-only token; ownership enforced', async () => {
  const { state, userKey, lib } = freshState();
  billing.billingStore(state);
  state.genesis.paystackSubscriptions = {
    SUB_1: { subscriptionCode: 'SUB_1', userKey, email: EMAIL, planId: 'pro', emailToken: 'tok_cancel' },
  };
  lib.billing.plan = 'pro';
  lib.billing.subscription = { provider: 'paystack', planId: 'pro', status: 'active', subscriptionCode: 'SUB_1' };

  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({ status: true, data: {} }));
  const out = await billing.cancelSubscription({ state, userKey, env: ENV, fetchImpl });
  assert.equal(out.status, 'non_renewing');
  assert.equal(calls[0].url, 'https://api.paystack.co/subscription/disable');
  assert.deepEqual(calls[0].body, { code: 'SUB_1', token: 'tok_cancel' });
  assert.equal(JSON.stringify(out).includes('tok_cancel'), false);
  assert.equal(lib.billing.subscription.status, 'non_renewing');

  state.genesis.paystackSubscriptions.SUB_1.userKey = 'u_someone_else';
  await assert.rejects(
    billing.cancelSubscription({ state, userKey, env: ENV, fetchImpl }),
    /does not belong/,
  );
  const none = freshState('none@example.com');
  assert.equal((await billing.cancelSubscription({
    state: none.state, userKey: none.userKey, env: ENV, fetchImpl,
  })).status, 'not_found');
});

test('verifyTransaction hits the Paystack verify endpoint and rejects bad references', async () => {
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({
    status: true, data: successTx('gen_abc', 500_000),
  }));
  const tx = await billing.verifyTransaction('gen_abc', { env: ENV, fetchImpl });
  assert.equal(tx.status, 'success');
  assert.equal(calls[0].url, 'https://api.paystack.co/transaction/verify/gen_abc');
  await assert.rejects(billing.verifyTransaction('../secret', { env: ENV, fetchImpl }), /valid Paystack/);
  assert.equal(calls.length, 1);
});

test('product surface is Paystack only (no other payment provider copy)', () => {
  const root = path.join(__dirname, '..');
  const files = [
    'server.js', 'src/payments.js', 'src/paystackBilling.js', 'src/scale.js',
    'src/config.js', 'src/whatsapp.js', 'public/app.js', 'public/index.html',
    'public/landing.html', 'public/pricing.html', 'public/help.html',
    '.env.example', 'README.md',
  ];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.equal(/stripe|flutterwave/i.test(text), false, file);
  }
  assert.match(fs.readFileSync(path.join(root, 'public/pricing.html'), 'utf8'), /Paystack only/);
  assert.match(fs.readFileSync(path.join(root, 'public/app.js'), 'utf8'), /\/api\/billing\/verify/);
});

/* ---- Server endpoints with a seeded intent + signed webhook ---- */
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'genesis-paystack-'));
const stateFile = path.join(stateDir, 'state.json');
process.env.STATE_FILE = stateFile;
process.env.PAYSTACK_SECRET_KEY = SECRET;
for (const n of ['WORKOS_API_KEY', 'WORKOS_CLIENT_ID', 'WORKOS_CONNECTOR_URL']) delete process.env[n];
{
  const { state, userKey } = freshState();
  billing.billingStore(state);
  state.genesis.billingTransactions.gen_server_pack = {
    reference: 'gen_server_pack', userKey, email: EMAIL, kind: 'credit_pack',
    itemId: 'starter', planId: null, credits: 250, amountMinor: 500_000,
    currency: 'NGN', recurring: false, planCode: null, mode: 'test',
    status: 'initialized', createdAt: new Date().toISOString(), fulfilledAt: null,
  };
  fs.writeFileSync(stateFile, JSON.stringify(state));
}
const { server } = require('../server');
let base;
test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

function jar() {
  const cookies = {};
  return {
    header: () => Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
    absorb(res) {
      for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
        const [pair] = c.split(';'); const i = pair.indexOf('=');
        const name = pair.slice(0, i); const value = pair.slice(i + 1);
        if (value) cookies[name] = value; else delete cookies[name];
      }
    },
  };
}
async function call(j, method, pathname, body, headers = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(j && j.header() ? { cookie: j.header() } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  if (j) j.absorb(res);
  const text = await res.text();
  let parsed = null; try { parsed = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, body: parsed, text };
}

test('server: guest billing 401, signed-in free/provider guard, signed webhook grants once', async () => {
  const guest = jar();
  assert.equal((await call(guest, 'POST', '/api/billing/checkout', { planId: 'personal' })).status, 401);
  assert.equal((await call(guest, 'POST', '/api/billing/verify', { reference: 'gen_server_pack' })).status, 401);
  assert.equal((await call(guest, 'POST', '/api/billing/cancel', {})).status, 401);

  const user = jar();
  const signin = await call(user, 'POST', '/api/auth/signin', { name: 'Ada', email: EMAIL, password: 'ada-password-1', mode: 'sign-up' });
  assert.equal(signin.status, 200);

  const wrongProvider = await call(user, 'POST', '/api/billing/checkout', { planId: 'personal', provider: 'stripe' });
  assert.equal(wrongProvider.status, 400);
  assert.match(wrongProvider.body.error, /Paystack only/);

  const free = await call(user, 'POST', '/api/billing/checkout', { planId: 'free' });
  assert.equal(free.status, 200);
  assert.equal(free.body.status, 'free_plan');

  const before = await call(user, 'GET', '/api/billing');
  assert.equal(before.body.billing.balance, 30);
  assert.equal(before.body.paystack.mode, 'test');
  assert.equal(JSON.stringify(before.body).includes(SECRET), false);

  const payload = JSON.stringify({
    event: 'charge.success',
    data: successTx('gen_server_pack', 500_000, {
      metadata: { user_key: billing.userKeyForEmail(EMAIL), item_id: 'starter' },
    }),
  });
  const unsigned = await call(null, 'POST', '/webhooks/paystack', payload);
  assert.equal(unsigned.status, 401);

  const signature = crypto.createHmac('sha512', SECRET).update(payload).digest('hex');
  const delivered = await call(null, 'POST', '/webhooks/paystack', payload, { 'x-paystack-signature': signature });
  assert.equal(delivered.status, 200);
  assert.equal(delivered.body.applied, true);
  assert.equal(delivered.body.duplicate, false);

  const after = await call(user, 'GET', '/api/billing');
  assert.equal(after.body.billing.balance, 280);

  const redelivered = await call(null, 'POST', '/webhooks/paystack', payload, { 'x-paystack-signature': signature });
  assert.equal(redelivered.status, 200);
  assert.equal(redelivered.body.duplicate, true);
  assert.equal((await call(user, 'GET', '/api/billing')).body.billing.balance, 280);
});
