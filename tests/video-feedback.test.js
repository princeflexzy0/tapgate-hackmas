'use strict';
/* 2026-12-29 Princeflexzy video feedback regressions. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('users never see providers or env names in workspace', () => {
  const index = read('public/index.html'), app = read('public/app.js');
  assert.doesNotMatch(index + app, /providersPanel|Connected services|environment variables/);
  assert.doesNotMatch(app, /[A-Z][A-Z0-9_]{4,}_(KEY|TOKEN|SECRET|ID)\b/);
  assert.match(index, /id="demoPanel"/);
  assert.match(index, /jump-bar/);
});

test('seller bank auto-link: no manual subaccount code field', () => {
  const app = read('public/app.js'), server = read('server.js');
  assert.doesNotMatch(app, /Subaccount code|ACCT_/);
  assert.match(app, /Check my account/);
  assert.match(app, /Yes — connect this bank/);
  assert.match(server, /\/api\/genesis\/bank\/resolve/);
  assert.match(server, /api\.paystack\.co\/subaccount/);
  assert.match(server, /percentage_charge:plan\.commissionPercent/);
  assert.doesNotMatch(server, /accountNumber,?\s*\n?\s*commissionPercent/); // full number never stored
  assert.match(server, /accountLast4:accountNumber\.slice\(-4\)/);
});

test('logo upload has preview, explicit save and downscale', () => {
  const app = read('public/app.js');
  assert.match(app, /bmLogoSave/);
  assert.match(app, /Logo picked/);
  assert.match(app, /downscale\(f,512/);
  assert.match(app, /Logo saved ✓/);
});

test('plan limits are plain and custom domain is gated', () => {
  const { planLimits } = require('../src/scale');
  const free = planLimits({ billing: { plan: 'free', balance: 50, ledger: [], period: new Date().toISOString().slice(0, 7) } });
  assert.equal(free.appLimit, 1);
  assert.equal(free.features.find((f) => f.id === 'customDomain').included, false);
  assert.equal(free.features.find((f) => f.id === 'whatsapp').unlock, 'Pro $30/mo');
  assert.match(free.note, /Starter \(\$5\/mo\) unlocks publishing/);
  assert.match(read('server.js'), /Custom domain \/ DNS needs Personal/);
  assert.match(read('public/app.js'), /what is included and what is limited/);
});

test('editor explains where things show; products carry stock', () => {
  const app = read('public/app.js');
  assert.match(app, /shows in your site footer/);
  assert.match(app, /Stock left \(inventory\)/);
  assert.match(app, /shows on your/);
});
