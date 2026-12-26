'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { paymentMode, paymentStatus, previewCheckout } = require('../src/payments');
const { configStatus, providerSetup, readinessSummary } = require('../src/config');

const FAKE = {
  OPENAI_API_KEY: 'sk-fake-openai-do-not-expose',
  DEEPGRAM_API_KEY: 'dg-fake-do-not-expose',
  STRIPE_SECRET_KEY: 'sk_test_fake_do_not_expose',
  STRIPE_CONNECT_CLIENT_ID: 'ca_fake_do_not_expose',
  PAYSTACK_SECRET_KEY: 'sk_live_fake_do_not_expose',
  GENESIS_COMMISSION_BPS: '1000',
};

function assertNoSecrets(serialised) {
  // Commission bps is excluded: a computed commission can legitimately
  // equal it numerically; the bps value itself is never serialised.
  for (const [name, value] of Object.entries(FAKE)) {
    if (name === 'GENESIS_COMMISSION_BPS') continue;
    assert.equal(serialised.includes(value), false, `leaked ${value.slice(0, 8)}…`);
  }
}

test('paymentMode labels test/live/unknown/unconfigured from key prefix only', () => {
  const modes = paymentMode(FAKE);
  assert.equal(modes.stripe.mode, 'test');
  assert.equal(modes.stripe.testMode, true);
  assert.match(modes.stripe.label, /Test mode — no real money/);
  assert.equal(modes.paystack.mode, 'live');
  assert.equal(modes.paystack.liveMode, true);
  assert.match(modes.paystack.label, /Live mode — real money/);
  assert.equal(modes.anyTestMode, true);
  assert.equal(modes.anyLiveMode, true);
  assertNoSecrets(JSON.stringify(modes));

  assert.equal(paymentMode({ STRIPE_SECRET_KEY: 'rk_test_x' }).stripe.mode, 'test');
  assert.equal(paymentMode({ STRIPE_SECRET_KEY: 'something-else' }).stripe.mode, 'unknown');
  assert.equal(paymentMode({}).stripe.mode, 'unconfigured');
  assert.equal(paymentMode({}).paystack.testMode, false);
  // paymentStatus contract is unchanged: booleans only.
  const status = paymentStatus(FAKE);
  assert.equal(status.stripe.configured, true);
  assert.equal('mode' in status.stripe, false);
});

test('previewCheckout is a safe dry-run: no checkout, missing names, mode label', () => {
  const ready = previewCheckout({
    provider: 'stripe', amountMinor: 10_000, currency: 'USD',
    email: 'buyer@example.test', connectedAccountId: 'acct_seller',
    successUrl: 'https://example.test/ok', cancelUrl: 'https://example.test/no',
  }, { env: FAKE });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.dryRun, true);
  assert.equal(ready.externalCalls, false);
  assert.equal(ready.checkoutUrl, null);
  assert.equal(ready.commissionMinor, 1_000);
  assert.equal(ready.mode, 'test');
  assert.equal(ready.testMode, true);
  assert.match(ready.label, /Dry run only/);
  assertNoSecrets(JSON.stringify(ready));
  assert.equal(JSON.stringify(ready).includes('acct_seller'), false);

  const missing = previewCheckout(
    { provider: 'paystack', amountMinor: 500_000 },
    { env: {} },
  );
  assert.equal(missing.status, 'setup_required');
  assert.deepEqual(missing.missing, [
    'PAYSTACK_SECRET_KEY', 'GENESIS_COMMISSION_BPS', 'paystackSubaccount', 'email',
  ]);
  assert.equal(missing.mode, 'unconfigured');
  assert.equal(missing.testMode, false);
});

test('providerSetup lists env names only; readinessSummary counts honestly', () => {
  const guide = providerSetup();
  assert.deepEqual(guide.map((g) => g.id),
    ['llm', 'deepgram', 'pinecone', 'box', 'workos', 'stripe', 'paystack']);
  for (const entry of guide) {
    assert.ok(entry.requiredEnv.length > 0, entry.id);
    assert.ok(entry.fallback, entry.id);
    for (const name of [...entry.requiredEnv, ...entry.optionalEnv]) {
      assert.match(name, /^[A-Z][A-Z0-9_]+$/);
    }
  }
  guide[0].requiredEnv.push('MUTATED');
  assert.equal(providerSetup()[0].requiredEnv.includes('MUTATED'), false);

  const summary = readinessSummary(configStatus(FAKE), paymentStatus(FAKE));
  assert.equal(summary.totalCount, 7);
  assert.deepEqual(summary.configured.sort(), ['deepgram', 'llm', 'paystack', 'stripe']);
  assert.deepEqual(summary.fallback.sort(), ['box', 'pinecone', 'workos']);
  assert.equal(summary.allConfigured, false);
  assert.match(summary.label, /4 of 7 providers configured/);
  assertNoSecrets(JSON.stringify({ guide: providerSetup(), summary }));
});

test('server exposes provider readiness + safe test endpoint without secrets', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'genesis-test-'));
  process.env.STATE_FILE = path.join(tmp, 'state.json');
  Object.assign(process.env, FAKE);
  delete process.env.PINECONE_API_KEY;
  delete process.env.WORKOS_API_KEY;
  delete process.env.WORKOS_CLIENT_ID;
  delete process.env.BOX_ACCESS_TOKEN;
  const { server } = require('../server');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const statusRes = await fetch(`${base}/api/config/status`);
  assert.equal(statusRes.status, 200);
  const status = await statusRes.json();
  assert.equal(status.providers.llm.configured, true);
  assert.equal(status.providers.workos.configured, false);
  assert.equal(status.payments.stripe.configured, true);
  assert.equal(status.paymentModes.stripe.mode, 'test');
  assert.equal(status.paymentModes.paystack.mode, 'live');
  assert.equal(status.readiness.configuredCount, 4);
  assert.ok(status.envNames.includes('PAYSTACK_SECRET_KEY'));
  assert.ok(status.providerSetup.some((g) => g.id === 'paystack'));
  assertNoSecrets(JSON.stringify(status));

  const state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.paymentModes.stripe.testMode, true);
  assert.equal(state.readiness.totalCount, 7);
  assertNoSecrets(JSON.stringify(state));

  const testRes = await fetch(`${base}/api/providers/test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ amountMinor: 20_000 }),
  });
  assert.equal(testRes.status, 200);
  const result = await testRes.json();
  assert.equal(result.dryRun, true);
  assert.equal(result.externalCalls, false);
  assert.match(result.note, /no provider was contacted/);
  assert.equal(result.checks.length, 7);
  const stripeCheck = result.checks.find((c) => c.id === 'stripe');
  assert.equal(stripeCheck.configured, true);
  assert.equal(stripeCheck.testMode, true);
  const workosCheck = result.checks.find((c) => c.id === 'workos');
  assert.equal(workosCheck.configured, false);
  assert.match(workosCheck.note, /Not configured/);
  assert.equal(result.checkoutDryRun.stripe.status, 'ready');
  assert.equal(result.checkoutDryRun.stripe.commissionMinor, 2_000);
  assert.equal(result.checkoutDryRun.stripe.checkoutUrl, null);
  assert.equal(result.checkoutDryRun.paystack.mode, 'live');
  assertNoSecrets(JSON.stringify(result));

  // Workspace + landing carry the panel / honest provider copy.
  const workspace = await (await fetch(`${base}/app`)).text();
  assert.match(workspace, /id="providersPanel"/);
  assert.match(workspace, /Run configuration test/);
  assert.match(workspace, /never paste a key here/);
  const landing = await (await fetch(`${base}/`)).text();
  assert.match(landing, /Real integrations\. Honest fallbacks\./);
  assert.match(landing, /Test mode labelled/);
});
