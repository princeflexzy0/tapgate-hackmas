'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  calculateCommission,
  createCheckout,
  paymentStatus,
} = require('../src/payments');
const { transcribeAudio } = require('../src/voice');

function fakeResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
  };
}

function captureFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  return { calls, fetchImpl };
}

function assertBooleansOnly(value) {
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) assertBooleansOnly(nested);
    return;
  }
  assert.equal(typeof value, 'boolean');
}

const stripeEnv = {
  STRIPE_SECRET_KEY: 'sk_test_do_not_expose',
  STRIPE_CONNECT_CLIENT_ID: 'ca_do_not_expose',
  GENESIS_COMMISSION_BPS: '1000',
};

const paystackEnv = {
  PAYSTACK_SECRET_KEY: 'sk_paystack_do_not_expose',
  GENESIS_COMMISSION_BPS: '750',
};

test('paymentStatus reports booleans only, without secret or commission values', () => {
  const status = paymentStatus({ ...stripeEnv, ...paystackEnv });
  assertBooleansOnly(status);
  assert.equal(status.configured, true);
  assert.deepEqual(status.stripe, {
    configured: true,
    secretKeyConfigured: true,
    connectClientIdConfigured: true,
    commissionConfigured: true,
  });
  assert.deepEqual(status.paystack, {
    configured: true,
    secretKeyConfigured: true,
    commissionConfigured: true,
  });

  const serialised = JSON.stringify(status);
  for (const secret of [
    stripeEnv.STRIPE_SECRET_KEY,
    stripeEnv.STRIPE_CONNECT_CLIENT_ID,
    paystackEnv.PAYSTACK_SECRET_KEY,
    '1000',
    '750',
  ]) {
    assert.equal(serialised.includes(secret), false);
  }

  // Partial / invalid configuration is reported per requirement.
  const partial = paymentStatus({
    STRIPE_SECRET_KEY: 'sk_test_partial',
    GENESIS_COMMISSION_BPS: 'not-a-number',
  });
  assert.equal(partial.configured, false);
  assert.equal(partial.stripe.secretKeyConfigured, true);
  assert.equal(partial.stripe.connectClientIdConfigured, false);
  assert.equal(partial.stripe.commissionConfigured, false);
  assert.equal(partial.paystack.secretKeyConfigured, false);
  assertBooleansOnly(partial);

  assert.equal(paymentStatus({ GENESIS_COMMISSION_BPS: '0' }).stripe.commissionConfigured, true);
  assert.equal(paymentStatus({ GENESIS_COMMISSION_BPS: '10001' }).stripe.commissionConfigured, false);
  assert.equal(paymentStatus({}).configured, false);
});

test('calculateCommission rounds half-up in minor units and validates inputs', () => {
  assert.equal(calculateCommission(10_000, 1_000), 1_000);
  assert.equal(calculateCommission(9_999, 750), 750); // 749.925 -> 750
  assert.equal(calculateCommission(5, 1_000), 1); // 0.5 -> 1 (half-up)
  assert.equal(calculateCommission(4, 1_000), 0);
  assert.equal(calculateCommission(10_000, 0), 0);
  assert.equal(calculateCommission(10_000, 10_000), 10_000);
  assert.equal(calculateCommission(0, 1_000), 0);

  assert.throws(() => calculateCommission(-1, 1_000), RangeError);
  assert.throws(() => calculateCommission(10.5, 1_000), TypeError);
  assert.throws(() => calculateCommission(10_000, -1), RangeError);
  assert.throws(() => calculateCommission(10_000, 10_001), RangeError);
  assert.throws(() => calculateCommission(10_000, 12.5), TypeError);
});

test('createCheckout returns labelled setup_required without calling the provider when config is missing', async () => {
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({}));

  const stripe = await createCheckout({
    provider: 'stripe',
    amountMinor: 5_000,
    currency: 'USD',
    email: 'buyer@example.test',
    productName: 'Client Pipeline template',
    successUrl: 'https://example.test/success',
    cancelUrl: 'https://example.test/cancel',
  }, { env: { STRIPE_SECRET_KEY: stripeEnv.STRIPE_SECRET_KEY }, fetchImpl });

  assert.equal(stripe.status, 'setup_required');
  assert.equal(stripe.setupRequired, true);
  assert.match(stripe.label, /^Setup required:/);
  assert.deepEqual(stripe.missing, [
    'STRIPE_CONNECT_CLIENT_ID',
    'GENESIS_COMMISSION_BPS',
    'connectedAccountId',
  ]);
  assert.equal(stripe.checkoutUrl, null);
  assert.equal(JSON.stringify(stripe).includes(stripeEnv.STRIPE_SECRET_KEY), false);

  const paystack = await createCheckout({
    provider: 'paystack',
    amountMinor: 500_000,
    currency: 'NGN',
    productName: 'Client Pipeline template',
  }, { env: {}, fetchImpl });

  assert.equal(paystack.status, 'setup_required');
  assert.deepEqual(paystack.missing, [
    'PAYSTACK_SECRET_KEY',
    'GENESIS_COMMISSION_BPS',
    'paystackSubaccount',
    'email',
  ]);
  assert.equal(calls.length, 0);
});

test('createCheckout creates a Stripe Connect destination-charge Checkout session', async () => {
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({
    id: 'cs_test_123',
    url: 'https://checkout.stripe.com/c/pay/cs_test_123',
  }));

  const result = await createCheckout({
    provider: 'stripe',
    amountMinor: 12_345,
    currency: 'USD',
    email: 'buyer@example.test',
    productName: 'Client Pipeline template',
    connectedAccountId: 'acct_seller_123',
    successUrl: 'https://example.test/success',
    cancelUrl: 'https://example.test/cancel',
  }, { env: stripeEnv, fetchImpl });

  assert.equal(result.status, 'created');
  assert.equal(result.provider, 'stripe');
  assert.equal(result.sessionId, 'cs_test_123');
  assert.equal(result.checkoutUrl, 'https://checkout.stripe.com/c/pay/cs_test_123');
  assert.equal(result.commissionMinor, 1_235); // 10% of 12345, half-up
  assert.equal(result.applicationFeeAmount, 1_235);
  assert.equal(JSON.stringify(result).includes(stripeEnv.STRIPE_SECRET_KEY), false);
  assert.equal(JSON.stringify(result).includes(stripeEnv.STRIPE_CONNECT_CLIENT_ID), false);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${stripeEnv.STRIPE_SECRET_KEY}`);
  assert.equal(calls[0].init.headers['Content-Type'], 'application/x-www-form-urlencoded');

  const form = new URLSearchParams(calls[0].init.body);
  assert.equal(form.get('mode'), 'payment');
  assert.equal(form.get('success_url'), 'https://example.test/success');
  assert.equal(form.get('cancel_url'), 'https://example.test/cancel');
  assert.equal(form.get('customer_email'), 'buyer@example.test');
  assert.equal(form.get('line_items[0][quantity]'), '1');
  assert.equal(form.get('line_items[0][price_data][currency]'), 'usd');
  assert.equal(form.get('line_items[0][price_data][unit_amount]'), '12345');
  assert.equal(form.get('line_items[0][price_data][product_data][name]'), 'Client Pipeline template');
  assert.equal(form.get('payment_intent_data[application_fee_amount]'), '1235');
  assert.equal(form.get('payment_intent_data[transfer_data][destination]'), 'acct_seller_123');
});

test('createCheckout initializes a Paystack split transaction', async () => {
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({
    status: true,
    message: 'Authorization URL created',
    data: {
      authorization_url: 'https://checkout.paystack.com/abc123',
      access_code: 'abc123',
      reference: 'ref_123',
    },
  }));

  const result = await createCheckout({
    provider: 'paystack',
    amountMinor: 500_000,
    currency: 'NGN',
    email: 'buyer@example.test',
    productName: 'Client Pipeline template',
    paystackSubaccount: 'ACCT_seller_123',
    successUrl: 'https://example.test/success',
    cancelUrl: 'https://example.test/cancel',
  }, { env: paystackEnv, fetchImpl });

  assert.equal(result.status, 'created');
  assert.equal(result.provider, 'paystack');
  assert.equal(result.checkoutUrl, 'https://checkout.paystack.com/abc123');
  assert.equal(result.authorizationUrl, result.checkoutUrl);
  assert.equal(result.reference, 'ref_123');
  assert.equal(result.accessCode, 'abc123');
  assert.equal(result.commissionMinor, 37_500); // 7.5% of 500000
  assert.equal(result.transactionCharge, 37_500);
  assert.equal(JSON.stringify(result).includes(paystackEnv.PAYSTACK_SECRET_KEY), false);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.paystack.co/transaction/initialize');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${paystackEnv.PAYSTACK_SECRET_KEY}`);
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');

  const payload = JSON.parse(calls[0].init.body);
  assert.equal(payload.email, 'buyer@example.test');
  assert.equal(payload.amount, 500_000);
  assert.equal(payload.currency, 'NGN');
  assert.equal(payload.callback_url, 'https://example.test/success');
  assert.equal(payload.subaccount, 'ACCT_seller_123');
  assert.equal(payload.transaction_charge, 37_500);
  assert.equal(payload.metadata.product_name, 'Client Pipeline template');
  assert.equal(payload.metadata.cancel_url, 'https://example.test/cancel');
});

test('createCheckout provider errors and invalid input never expose keys', async () => {
  const stripeFailure = captureFetch(async () => fakeResponse({
    error: { message: `bad key ${stripeEnv.STRIPE_SECRET_KEY}` },
  }, 401));
  await assert.rejects(
    createCheckout({
      provider: 'stripe',
      amountMinor: 1_000,
      currency: 'USD',
      connectedAccountId: 'acct_seller_123',
      successUrl: 'https://example.test/success',
      cancelUrl: 'https://example.test/cancel',
    }, { env: stripeEnv, fetchImpl: stripeFailure.fetchImpl }),
    (error) => {
      assert.match(error.message, /stripe checkout failed \(HTTP 401\)/);
      assert.equal(error.message.includes(stripeEnv.STRIPE_SECRET_KEY), false);
      return true;
    },
  );

  const paystackFailure = captureFetch(async () => fakeResponse({
    status: false,
    message: `bad key ${paystackEnv.PAYSTACK_SECRET_KEY}`,
  }));
  await assert.rejects(
    createCheckout({
      provider: 'paystack',
      amountMinor: 1_000,
      currency: 'NGN',
      email: 'buyer@example.test',
      paystackSubaccount: 'ACCT_seller_123',
    }, { env: paystackEnv, fetchImpl: paystackFailure.fetchImpl }),
    (error) => {
      assert.match(error.message, /paystack checkout failed/);
      assert.equal(error.message.includes(paystackEnv.PAYSTACK_SECRET_KEY), false);
      return true;
    },
  );

  await assert.rejects(
    createCheckout({ provider: 'unknown', amountMinor: 100 }, { env: {}, fetchImpl: async () => fakeResponse({}) }),
    TypeError,
  );
  await assert.rejects(
    createCheckout({ provider: 'stripe', amountMinor: 0 }, { env: stripeEnv, fetchImpl: async () => fakeResponse({}) }),
    RangeError,
  );
  await assert.rejects(
    createCheckout({ provider: 'paystack', amountMinor: 100, email: 'not-an-email' }, { env: paystackEnv, fetchImpl: async () => fakeResponse({}) }),
    TypeError,
  );
});

test('transcribeAudio returns a labelled browser fallback when Deepgram is not configured', async () => {
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({}));

  const result = await transcribeAudio({
    audioBase64: Buffer.from('fake-audio').toString('base64'),
    mimeType: 'audio/webm',
    transcript: '  Build a planner for my clients  ',
  }, { env: {}, fetchImpl });

  assert.equal(result.transcript, 'Build a planner for my clients');
  assert.equal(result.provider, 'browser');
  assert.equal(result.source, 'browser-transcript');
  assert.equal(result.fallback, true);
  assert.equal(result.fallbackReason, 'not_configured');
  assert.match(result.label, /Browser transcript fallback/);
  assert.equal(result.confidence, null);
  assert.equal(calls.length, 0);

  await assert.rejects(
    transcribeAudio({ audioBase64: Buffer.from('x').toString('base64') }, { env: {}, fetchImpl }),
    /setup required: set DEEPGRAM_API_KEY or provide a browser transcript/,
  );
});

test('transcribeAudio calls the Deepgram prerecorded API and parses the response', async () => {
  const audio = Buffer.from('fake-audio-bytes');
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({
    metadata: { request_id: 'req_123' },
    results: {
      channels: [{
        alternatives: [{
          transcript: 'Build a client planner',
          confidence: 0.97,
          words: [{ word: 'build', start: 0, end: 0.4, confidence: 0.99 }],
        }],
      }],
    },
  }));

  const result = await transcribeAudio({
    audioBase64: audio.toString('base64'),
    mimeType: 'audio/webm;codecs=opus',
    transcript: 'browser words that should not win',
  }, { env: { DEEPGRAM_API_KEY: 'dg_do_not_expose' }, fetchImpl });

  assert.equal(result.status, 'ok');
  assert.equal(result.transcript, 'Build a client planner');
  assert.equal(result.confidence, 0.97);
  assert.equal(result.provider, 'deepgram');
  assert.equal(result.fallback, false);
  assert.equal(result.model, 'nova-3');
  assert.equal(result.words.length, 1);
  assert.equal(JSON.stringify(result).includes('dg_do_not_expose'), false);

  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, 'https://api.deepgram.com/v1/listen');
  assert.equal(url.searchParams.get('model'), 'nova-3');
  assert.equal(url.searchParams.get('smart_format'), 'true');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Token dg_do_not_expose');
  assert.equal(calls[0].init.headers['Content-Type'], 'audio/webm');
  assert.deepEqual(calls[0].init.body, audio);
});

test('transcribeAudio falls back to the browser transcript on Deepgram failure', async () => {
  const failing = captureFetch(async () => fakeResponse({
    err_msg: 'bad key dg_do_not_expose',
  }, 500));

  const result = await transcribeAudio({
    audioBase64: Buffer.from('fake-audio').toString('base64'),
    mimeType: 'audio/wav',
    transcript: 'typed fallback words',
  }, { env: { DEEPGRAM_API_KEY: 'dg_do_not_expose' }, fetchImpl: failing.fetchImpl });

  assert.equal(result.transcript, 'typed fallback words');
  assert.equal(result.provider, 'browser');
  assert.equal(result.fallback, true);
  assert.equal(result.fallbackReason, 'provider_error');
  assert.match(result.label, /Browser transcript fallback/);

  // Without a fallback transcript the error is generic and key-free.
  await assert.rejects(
    transcribeAudio({
      audioBase64: Buffer.from('fake-audio').toString('base64'),
      mimeType: 'audio/wav',
    }, { env: { DEEPGRAM_API_KEY: 'dg_do_not_expose' }, fetchImpl: failing.fetchImpl }),
    (error) => {
      assert.match(error.message, /Deepgram transcription failed \(HTTP 500\)/);
      assert.equal(error.message.includes('dg_do_not_expose'), false);
      return true;
    },
  );

  // Configured but no audio: labelled fallback; invalid base64 throws.
  const noAudio = await transcribeAudio(
    { transcript: 'browser only' },
    { env: { DEEPGRAM_API_KEY: 'dg_do_not_expose' }, fetchImpl: failing.fetchImpl },
  );
  assert.equal(noAudio.fallbackReason, 'missing_audio');
  await assert.rejects(
    transcribeAudio(
      { audioBase64: '!!!not-base64!!!' },
      { env: { DEEPGRAM_API_KEY: 'dg_do_not_expose' }, fetchImpl: failing.fetchImpl },
    ),
    TypeError,
  );
});
