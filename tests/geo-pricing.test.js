'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const geo = require('../src/geoPricing');
const scale = require('../src/scale');
const billing = require('../src/paystackBilling');

test('Nigeria sees NGN, foreign/unknown sees USD card-only', () => {
  const ng = geo.pricingForCountry('NG');
  assert.equal(ng.displayCurrency, 'NGN');
  assert.equal(ng.displaySymbol, '₦');
  assert.deepEqual(ng.channels, ['card']);
  for (const code of ['US', 'GB', null, 'XX']) {
    const foreign = geo.pricingForCountry(code);
    assert.equal(foreign.displayCurrency, 'USD');
    assert.equal(foreign.cardOnly, true);
    assert.deepEqual(foreign.channels, ['card']);
    assert.equal(foreign.chargeCurrency, 'NGN'); // settlement stays naira
  }
});

test('country from edge headers and env override, never client input', () => {
  assert.equal(geo.countryFromHeaders({ 'cf-ipcountry': 'ng' }), 'NG');
  assert.equal(geo.countryFromHeaders({ 'x-vercel-ip-country': 'US' }), 'US');
  assert.equal(geo.countryFromHeaders({ 'cf-ipcountry': 'XX' }), null);
  assert.equal(geo.geoFromHeaders({ headers: {} }, { GENESIS_GEO_COUNTRY: 'NG' }).displayCurrency, 'NGN');
  assert.equal(geo.geoFromHeaders({ headers: {} }, {}).displayCurrency, 'USD');
});

test('resolveGeo uses IP lookup for forwarded client IP, private IP stays USD default', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ success: true, country_code: 'NG' }) });
  const ng = await geo.resolveGeo(
    { headers: { 'x-forwarded-for': '105.112.1.2, 10.0.0.1' }, socket: {} },
    { env: {}, fetchImpl },
  );
  assert.equal(ng.country, 'NG');
  assert.equal(ng.displayCurrency, 'NGN');
  assert.equal(ng.source, 'ip');
  const local = await geo.resolveGeo(
    { headers: {}, socket: { remoteAddress: '127.0.0.1' } },
    { env: {}, fetchImpl },
  );
  assert.equal(local.displayCurrency, 'USD');
});

test('billingState annotates display prices by geo', () => {
  const ng = scale.billingState({}, geo.pricingForCountry('NG'));
  assert.equal(ng.plans.find((p) => p.id === 'personal').displayLabel, '₦15,000');
  assert.equal(ng.creditPacks[0].displayLabel, '₦5,000');
  const us = scale.billingState({}, geo.pricingForCountry('US'));
  assert.equal(us.plans.find((p) => p.id === 'personal').displayLabel, '$15');
  assert.equal(us.plans.find((p) => p.id === 'pro').displayLabel, '$30');
  assert.equal(us.creditPacks[0].displayLabel, '$5');
  assert.equal(us.cardOnly, true);
});

test('foreign subscription + credit pack checkout are card-only with USD display', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ status: true, data: { authorization_url: 'https://checkout.paystack.com/x', access_code: 'x' } }) };
  };
  const state = { genesis: { users: {}, billingTransactions: {}, paystackPlans: {}, paystackSubscriptions: {} } };
  const env = { PAYSTACK_SECRET_KEY: 'sk_test_geo', PAYSTACK_PLAN_PRO: 'PLN_pro' };
  const foreign = geo.pricingForCountry('US');
  const sub = await billing.initializeBillingCheckout({
    state, userKey: 'u_geo', email: 'a@example.com', planId: 'pro', geo: foreign, env, fetchImpl,
  });
  assert.equal(sub.displayCurrency, 'USD');
  assert.equal(sub.displayPrice, 30);
  assert.deepEqual(calls[0].body.channels, ['card']);
  assert.equal(calls[0].body.metadata.display_currency, 'USD');
  assert.equal(state.genesis.billingTransactions[sub.reference].displayCurrency, 'USD');

  const pack = await billing.initializeBillingCheckout({
    state, userKey: 'u_geo', email: 'a@example.com', packId: 'starter', geo: foreign, env, fetchImpl,
  });
  assert.equal(pack.displayPrice, 5);
  assert.deepEqual(calls[1].body.channels, ['card']); // credits card-only too

  const ngPack = await billing.initializeBillingCheckout({
    state, userKey: 'u_geo', email: 'a@example.com', packId: 'starter',
    geo: geo.pricingForCountry('NG'), env, fetchImpl,
  });
  assert.equal(ngPack.displayCurrency, 'NGN');
  assert.equal(ngPack.displayPrice, 5000);
  assert.deepEqual(calls[2].body.channels, ['card']);
});
