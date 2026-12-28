'use strict';
/**
 * IP-based pricing display for GENESIS billing.
 *
 * Nigeria (NG) sees naira prices. Everywhere else sees US dollars and
 * card-only Paystack checkout. The Paystack charge itself stays in NGN
 * (settlement lands in Princeflexzy's Nigerian account; no USD
 * domiciliary account): Paystack/bank converts a foreign card charge to
 * its USD equivalent at checkout, as verified live 2026-12-28.
 *
 * Country resolution, in order:
 *  1. GENESIS_GEO_COUNTRY env override (ops/testing only)
 *  2. Edge/proxy country headers (Cloudflare, Vercel, CloudFront, …)
 *  3. IP lookup of the forwarded client IP (cached, short timeout)
 *  4. Unknown/private IP -> USD card-only (global default)
 * Client-supplied country in body/query is never trusted.
 */

const COUNTRY_HEADERS = [
  'cf-ipcountry',
  'x-vercel-ip-country',
  'cloudfront-viewer-country',
  'x-country-code',
  'x-geo-country',
  'x-appengine-country',
];

function cleanCountry(value) {
  const code = String(value || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === 'XX' || code === 'T1') return null;
  return code;
}

function countryFromHeaders(headers = {}) {
  for (const name of COUNTRY_HEADERS) {
    const code = cleanCountry(headers[name]);
    if (code) return code;
  }
  return null;
}

function clientIp(req) {
  const forwarded = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const real = String(req?.headers?.['x-real-ip'] || '').trim();
  const socket = String(req?.socket?.remoteAddress || '').trim();
  return (forwarded || real || socket).replace(/^::ffff:/i, '');
}

function isPrivateIp(ip) {
  const value = String(ip || '').trim().toLowerCase();
  if (!value || value === '::1' || value === 'localhost') return true;
  if (/^(10\.|127\.|192\.168\.|169\.254\.)/.test(value)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(value)) return true;
  if (/^(fc|fd|fe80):/.test(value)) return true;
  return false;
}

/** Pricing shape for a country code (null = unknown -> global USD). */
function pricingForCountry(country) {
  const code = cleanCountry(country);
  const nigeria = code === 'NG';
  return {
    country: code,
    nigeria,
    displayCurrency: nigeria ? 'NGN' : 'USD',
    displaySymbol: nigeria ? '₦' : '$',
    // Subscriptions and credit packs are card-only for everyone;
    // foreign users explicitly get card as the only channel.
    cardOnly: true,
    channels: ['card'],
    chargeCurrency: 'NGN',
    note: nigeria
      ? 'Prices in naira. Pay by card through Paystack; settlement lands in naira.'
      : 'Prices in US dollars. Card payment only through Paystack — your card is charged the dollar equivalent and GENESIS settles in naira.',
  };
}

function geoFromHeaders(req, env = process.env) {
  const override = cleanCountry((env || {}).GENESIS_GEO_COUNTRY);
  if (override) return { ...pricingForCountry(override), source: 'env' };
  const fromHeader = countryFromHeaders(req?.headers || {});
  if (fromHeader) return { ...pricingForCountry(fromHeader), source: 'header' };
  return { ...pricingForCountry(null), source: 'unknown' };
}

const cache = new Map(); // ip -> {country, at}
const CACHE_MS = 24 * 60 * 60 * 1000;

async function lookupCountry(ip, { fetchImpl, timeoutMs = 1200 } = {}) {
  if (isPrivateIp(ip)) return null;
  const hit = cache.get(ip);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.country;
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') return null;
  let country = null;
  try {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await doFetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country_code`, {
        headers: { accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      const data = response && response.ok ? await response.json().catch(() => null) : null;
      if (data && data.success !== false) country = cleanCountry(data.country_code);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    country = null;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(ip, { country, at: Date.now() });
  return country;
}

/** Full resolution: env/header first, then IP lookup. Never throws. */
async function resolveGeo(req, { env = process.env, fetchImpl } = {}) {
  const fast = geoFromHeaders(req, env);
  if (fast.source !== 'unknown') return fast;
  const ip = clientIp(req);
  const country = await lookupCountry(ip, { fetchImpl });
  if (country) return { ...pricingForCountry(country), source: 'ip' };
  return fast;
}

module.exports = {
  cleanCountry,
  clientIp,
  countryFromHeaders,
  geoFromHeaders,
  isPrivateIp,
  lookupCountry,
  pricingForCountry,
  resolveGeo,
};
