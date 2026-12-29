'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const payments = require('../src/payments');
const scale = require('../src/scale');

test('seller commission tiers: Free cannot sell, Starter 8%, Personal 5%, Pro 4%, Team 3%', () => {
  assert.deepEqual(payments.PLAN_COMMISSION_BPS, { free: 0, starter: 800, personal: 500, pro: 400, team: 300 });
  assert.equal(payments.commissionBpsForPlan('free', {}), 0);
  assert.equal(payments.commissionBpsForPlan('starter', {}), 800);
  assert.equal(payments.commissionBpsForPlan('personal', {}), 500);
  assert.equal(payments.commissionBpsForPlan('pro', {}), 400);
  assert.equal(payments.commissionBpsForPlan('team', {}), 300);
  assert.equal(payments.commissionBpsForPlan('unknown', {}), 800);
  assert.deepEqual(scale.PLANS.map((p) => p.commissionPercent), [0, 8, 5, 4, 3]);
  const billing = scale.billingState({ billing: { plan: 'pro', balance: 10, ledger: [], period: '2026-12' } });
  assert.equal(billing.sellerCommission.commissionPercent, 4);
  assert.deepEqual(billing.sellerCommission.tiers, { free: 0, starter: 8, personal: 5, pro: 4, team: 3 });
});

test('seller split checkout charges plan commission, seller keeps rest', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ status: true, data: { authorization_url: 'https://checkout.paystack.com/split', access_code: 's', reference: 'r' } }) };
  };
  const env = { PAYSTACK_SECRET_KEY: 'sk_test_split' }; // no commission env needed
  for (const [plan, commission] of [['starter', 8_000], ['personal', 5_000], ['pro', 4_000], ['team', 3_000]]) {
    const out = await payments.createCheckout({
      provider: 'paystack', amountMinor: 100_000, currency: 'NGN',
      email: 'buyer@example.test', paystackSubaccount: 'ACCT_seller', sellerPlanId: plan,
    }, { env, fetchImpl });
    assert.equal(out.commissionMinor, commission, plan);
    assert.equal(out.sellerAmountMinor, 100_000 - commission, plan);
    assert.equal(calls.at(-1).transaction_charge, commission, plan);
    assert.equal(calls.at(-1).subaccount, 'ACCT_seller');
    assert.equal(calls.at(-1).metadata.seller_plan, plan);
  }
});

test('providers hidden from public pages and guest workspace', () => {
  const landing = fs.readFileSync(path.join(__dirname, '..', 'public', 'landing.html'), 'utf8');
  assert.doesNotMatch(landing, /id="providers"|Deepgram|Pinecone|OpenAI, Gemini/);
  const index = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.doesNotMatch(index, /providersPanel|Connected services/);
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.doesNotMatch(app, /PAYSTACK_SECRET_KEY|WHATSAPP_ACCESS_TOKEN|ACCT_xxxx/);
  const pricing = fs.readFileSync(path.join(__dirname, '..', 'public', 'pricing.html'), 'utf8');
  assert.match(pricing, /Starter 8% · Personal 5% · Pro 4% · Team 3%/);
});
