'use strict';

/**
 * Marketplace checkout adapters for Stripe Connect and Paystack.
 *
 * Secrets are read from the supplied environment only and are used solely in
 * the Authorization header of the provider request. Status results contain
 * booleans only; checkout results and errors never contain secret values or
 * raw provider response bodies.
 */

const STRIPE_CHECKOUT_URL = 'https://api.stripe.com/v1/checkout/sessions';
const PAYSTACK_INITIALIZE_URL = 'https://api.paystack.co/transaction/initialize';
const MAX_BPS = 10_000;

function clean(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function parseBps(value) {
  const text = clean(value);
  if (text === undefined || !/^-?\d+$/.test(text)) return null;
  const bps = Number(text);
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > MAX_BPS) return null;
  return bps;
}

function commissionBps(env) {
  return parseBps(env && env.GENESIS_COMMISSION_BPS);
}

/**
 * Secret-free configuration status. Every leaf value is a boolean.
 */
function paymentStatus(env = process.env) {
  const source = env || {};
  const commissionConfigured = commissionBps(source) !== null;

  const stripeSecretKeyConfigured = Boolean(clean(source.STRIPE_SECRET_KEY));
  const stripeConnectClientIdConfigured = Boolean(clean(source.STRIPE_CONNECT_CLIENT_ID));
  const stripeConfigured = stripeSecretKeyConfigured
    && stripeConnectClientIdConfigured
    && commissionConfigured;

  const paystackSecretKeyConfigured = Boolean(clean(source.PAYSTACK_SECRET_KEY));
  const paystackConfigured = paystackSecretKeyConfigured && commissionConfigured;

  return {
    configured: stripeConfigured || paystackConfigured,
    stripe: {
      configured: stripeConfigured,
      secretKeyConfigured: stripeSecretKeyConfigured,
      connectClientIdConfigured: stripeConnectClientIdConfigured,
      commissionConfigured,
    },
    paystack: {
      configured: paystackConfigured,
      secretKeyConfigured: paystackSecretKeyConfigured,
      commissionConfigured,
    },
  };
}

/**
 * Platform commission in minor units, rounded half-up to the nearest minor
 * unit. BigInt arithmetic avoids precision loss on large amounts.
 */
function calculateCommission(amountMinor, bps) {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new TypeError('amountMinor must be an integer number of minor units');
  }
  if (amountMinor < 0) {
    throw new RangeError('amountMinor must not be negative');
  }
  if (!Number.isSafeInteger(bps)) {
    throw new TypeError('bps must be an integer');
  }
  if (bps < 0 || bps > MAX_BPS) {
    throw new RangeError(`bps must be between 0 and ${MAX_BPS}`);
  }

  const commission = (BigInt(amountMinor) * BigInt(bps) + 5_000n) / 10_000n;
  return Number(commission);
}

function normalizeProvider(value) {
  const provider = clean(value)?.toLowerCase().replace(/[\s_]+/g, '-');
  if (!provider) return null;
  if (provider === 'stripe' || provider === 'stripe-connect') return 'stripe';
  if (provider === 'paystack') return 'paystack';
  throw new TypeError('provider must be "stripe" or "paystack"');
}

function validateUrl(value, field) {
  const url = clean(value);
  if (!url) return undefined;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new TypeError(`${field} must be a valid URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new TypeError(`${field} must be an http(s) URL`);
  }
  return url;
}

function validateEmail(value) {
  const email = clean(value);
  if (!email) return undefined;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new TypeError('email must be a valid email address');
  }
  return email;
}

function setupRequired(provider, missing, details = {}) {
  return {
    status: 'setup_required',
    setupRequired: true,
    configured: false,
    provider,
    label: `Setup required: configure ${missing.join(', ')}`,
    missing: [...missing],
    checkoutUrl: null,
    url: null,
    amountMinor: details.amountMinor ?? null,
    currency: details.currency ?? null,
    commissionMinor: details.commissionMinor ?? null,
    mock: false,
  };
}

async function readJson(response) {
  if (!response || typeof response.json !== 'function') return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function providerError(provider, response, message) {
  const status = response && Number.isInteger(response.status) ? response.status : null;
  const error = new Error(message || `${provider} checkout failed${status ? ` (HTTP ${status})` : ''}`);
  error.provider = provider;
  error.status = status;
  error.code = 'provider_error';
  return error;
}

async function createStripeCheckout(input, env, fetchImpl, commissionMinor) {
  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('success_url', input.successUrl);
  form.set('cancel_url', input.cancelUrl);
  if (input.email) form.set('customer_email', input.email);
  form.set('line_items[0][quantity]', '1');
  form.set('line_items[0][price_data][currency]', input.currency.toLowerCase());
  form.set('line_items[0][price_data][unit_amount]', String(input.amountMinor));
  form.set('line_items[0][price_data][product_data][name]', input.productName);
  // Destination charge: the connected account receives the payment and the
  // platform keeps application_fee_amount as its commission.
  form.set('payment_intent_data[application_fee_amount]', String(commissionMinor));
  form.set('payment_intent_data[transfer_data][destination]', input.connectedAccountId);

  const response = await fetchImpl(STRIPE_CHECKOUT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${clean(env.STRIPE_SECRET_KEY)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  const data = await readJson(response);
  if (!response || !response.ok) throw providerError('stripe', response);
  if (!data || !clean(data.id) || !clean(data.url)) {
    throw providerError('stripe', response, 'stripe checkout failed (invalid response)');
  }

  return {
    status: 'created',
    setupRequired: false,
    configured: true,
    provider: 'stripe',
    id: data.id,
    sessionId: data.id,
    checkoutUrl: data.url,
    url: data.url,
    amountMinor: input.amountMinor,
    currency: input.currency,
    commissionMinor,
    applicationFeeAmount: commissionMinor,
    mock: false,
  };
}

async function createPaystackCheckout(input, env, fetchImpl, commissionMinor) {
  const payload = {
    email: input.email,
    amount: input.amountMinor,
    currency: input.currency,
    // Split payment: the subaccount receives the payment and the main
    // account keeps transaction_charge as its commission.
    subaccount: input.paystackSubaccount,
    transaction_charge: commissionMinor,
    metadata: {
      product_name: input.productName,
      ...(input.cancelUrl ? { cancel_url: input.cancelUrl } : {}),
    },
  };
  if (input.successUrl) payload.callback_url = input.successUrl;

  const response = await fetchImpl(PAYSTACK_INITIALIZE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${clean(env.PAYSTACK_SECRET_KEY)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = await readJson(response);
  if (!response || !response.ok || !data || data.status === false) {
    throw providerError('paystack', response);
  }
  const checkoutUrl = clean(data.data && data.data.authorization_url);
  if (!checkoutUrl) {
    throw providerError('paystack', response, 'paystack checkout failed (invalid response)');
  }

  return {
    status: 'created',
    setupRequired: false,
    configured: true,
    provider: 'paystack',
    reference: clean(data.data.reference) || null,
    accessCode: clean(data.data.access_code) || null,
    authorizationUrl: checkoutUrl,
    checkoutUrl,
    url: checkoutUrl,
    amountMinor: input.amountMinor,
    currency: input.currency,
    commissionMinor,
    transactionCharge: commissionMinor,
    mock: false,
  };
}

/**
 * Create a marketplace checkout.
 *
 * Missing provider configuration (or a missing destination account / required
 * checkout field) returns a labelled `setup_required` result instead of
 * calling the provider. Malformed values throw. Provider failures throw a
 * generic error carrying only the provider name and HTTP status.
 */
async function createCheckout(input = {}, deps = {}) {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl || deps.fetch || globalThis.fetch;
  const provider = normalizeProvider(input.provider);

  const amountMinor = input.amountMinor;
  if (amountMinor !== undefined && amountMinor !== null) {
    if (!Number.isSafeInteger(amountMinor)) {
      throw new TypeError('amountMinor must be an integer number of minor units');
    }
    if (amountMinor <= 0) {
      throw new RangeError('amountMinor must be greater than zero');
    }
  }

  const currencyInput = clean(input.currency);
  if (currencyInput && !/^[A-Za-z]{3}$/.test(currencyInput)) {
    throw new TypeError('currency must be a three-letter currency code');
  }
  const currency = (currencyInput || (provider === 'paystack' ? 'NGN' : 'USD')).toUpperCase();

  const normalized = {
    amountMinor: amountMinor ?? undefined,
    currency,
    email: validateEmail(input.email),
    productName: (clean(input.productName) || 'GENESIS purchase').slice(0, 250),
    connectedAccountId: clean(input.connectedAccountId),
    paystackSubaccount: clean(input.paystackSubaccount),
    successUrl: validateUrl(input.successUrl, 'successUrl'),
    cancelUrl: validateUrl(input.cancelUrl, 'cancelUrl'),
  };

  const bps = commissionBps(env);
  const details = {
    amountMinor: normalized.amountMinor ?? null,
    currency,
    commissionMinor: bps !== null && normalized.amountMinor !== undefined
      ? calculateCommission(normalized.amountMinor, bps)
      : null,
  };

  if (!provider) return setupRequired(null, ['provider'], details);

  const missing = [];
  if (provider === 'stripe') {
    if (!clean(env.STRIPE_SECRET_KEY)) missing.push('STRIPE_SECRET_KEY');
    if (!clean(env.STRIPE_CONNECT_CLIENT_ID)) missing.push('STRIPE_CONNECT_CLIENT_ID');
  } else if (!clean(env.PAYSTACK_SECRET_KEY)) {
    missing.push('PAYSTACK_SECRET_KEY');
  }
  if (bps === null) missing.push('GENESIS_COMMISSION_BPS');
  if (normalized.amountMinor === undefined) missing.push('amountMinor');
  if (provider === 'stripe') {
    if (!normalized.connectedAccountId) missing.push('connectedAccountId');
    if (!normalized.successUrl) missing.push('successUrl');
    if (!normalized.cancelUrl) missing.push('cancelUrl');
  } else {
    if (!normalized.paystackSubaccount) missing.push('paystackSubaccount');
    if (!normalized.email) missing.push('email');
  }

  if (missing.length) return setupRequired(provider, missing, details);
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function');
  }

  return provider === 'stripe'
    ? createStripeCheckout(normalized, env, fetchImpl, details.commissionMinor)
    : createPaystackCheckout(normalized, env, fetchImpl, details.commissionMinor);
}

module.exports = {
  calculateCommission,
  createCheckout,
  paymentStatus,
};
