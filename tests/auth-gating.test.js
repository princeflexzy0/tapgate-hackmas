'use strict';
/* Private workspace = server session only. Guest demo is isolated/limited. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.STATE_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'genesis-auth-')), 'state.json');
for (const n of ['WORKOS_API_KEY','WORKOS_CLIENT_ID','WORKOS_CONNECTOR_URL','WHATSAPP_OWNER_EMAIL']) delete process.env[n];

const { server } = require('../server');
let base;
test.before(async () => { await new Promise(r => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

function jar() {
  const cookies = {};
  return {
    header: () => Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
    absorb(res) {
      for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
        const [pair] = c.split(';'); const i = pair.indexOf('=');
        const name = pair.slice(0, i), value = pair.slice(i + 1);
        if (value) cookies[name] = value; else delete cookies[name];
      }
    },
    has: (n) => Boolean(cookies[n]),
  };
}
async function call(j, method, pathname, body, headers = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: { 'content-type': 'application/json', ...(j && j.header() ? { cookie: j.header() } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (j) j.absorb(res);
  const text = await res.text();
  let parsed = null; try { parsed = JSON.parse(text); } catch {}
  return { status: res.status, body: parsed, text };
}

test('guest gets isolated demo, no private data, private endpoints 401', async () => {
  const g1 = jar(), g2 = jar();
  const s1 = await call(g1, 'GET', '/api/state');
  assert.equal(s1.status, 200);
  assert.equal(s1.body.user.signedIn, false);
  assert.equal(s1.body.user.guest, true);
  assert.equal(s1.body.user.key, undefined);
  assert.deepEqual(s1.body.genesis.apps, []);
  assert.equal(s1.body.memory.appCount, 0);
  assert.ok(g1.has('genesis_guest'));

  const gen = await call(g1, 'POST', '/api/genesis/generate', { prompt: 'A CRM for my freelance clients' });
  assert.equal(gen.status, 200);
  const appId = gen.body.app.id;

  // Second guest cannot see first guest's demo app.
  const s2 = await call(g2, 'GET', '/api/state');
  assert.deepEqual(s2.body.genesis.apps, []);

  // Forged client identity headers are ignored.
  const forged = await call(g2, 'GET', '/api/state', undefined, { 'x-genesis-user': 'u_forged' });
  assert.equal(forged.body.user.signedIn, false);

  for (const [method, pathname, body] of [
    ['POST', '/api/genesis/publish', { appId }],
    ['POST', '/api/genesis/domain', { appId, domain: 'app.example.com' }],
    ['GET', `/api/genesis/export?appId=${appId}&format=json`],
    ['POST', '/api/billing/checkout', { planId: 'personal', provider: 'paystack' }],
    ['POST', '/api/tools/logo', { brand: 'Demo' }],
    ['GET', '/api/whatsapp/queue'],
    ['POST', '/api/whatsapp/approve', { draftId: 'x', actor: 'owner' }],
    ['POST', '/api/providers/verify', {}],
  ]) {
    const out = await call(g1, method, pathname, body);
    assert.equal(out.status, 401, `${method} ${pathname}`);
  }
  const reset = await call(g1, 'POST', '/api/reset', {});
  assert.equal(reset.status, 403);

  // Guest WhatsApp demo: draft only, no CRM persisted/exposed.
  const wa = await call(g1, 'POST', '/api/whatsapp/draft', { message: 'I want to order 2 pieces', demo: true });
  assert.equal(wa.status, 200);
  assert.deepEqual(wa.body.crm, { demo: true });
  assert.equal(wa.body.paymentLink, null);
  const waNoDemo = await call(g1, 'POST', '/api/whatsapp/draft', { message: 'order please' });
  assert.equal(waNoDemo.status, 401);
});

test('signed-in session opens private workspace; sign-out locks it again', async () => {
  const u = jar();
  const signin = await call(u, 'POST', '/api/auth/signin', { name: 'Ada', email: 'ada@example.com', password: 'ada-password-1', mode: 'sign-up' });
  assert.equal(signin.status, 200);
  assert.equal(signin.body.user.signedIn, true);
  assert.equal(signin.body.user.key, undefined);
  assert.ok(u.has('genesis_session'));

  const gen = await call(u, 'POST', '/api/genesis/generate', { prompt: 'Bookings for my salon' });
  assert.equal(gen.status, 200);
  const appId = gen.body.app.id;

  const state = await call(u, 'GET', '/api/state');
  assert.equal(state.body.user.signedIn, true);
  assert.equal(state.body.genesis.apps.length, 1);

  // A guest cannot see the signed-in user's private app.
  const g = jar();
  const guestState = await call(g, 'GET', '/api/state');
  assert.ok(!guestState.body.genesis.apps.some(a => a.id === appId));

  const pub = await call(u, 'POST', '/api/genesis/publish', { appId });
  assert.equal(pub.status, 402); // Free is taste-only; Starter unlocks publishing
  assert.match(pub.body.error, /Starter/);

  const out = await call(u, 'POST', '/api/auth/signout', {});
  assert.equal(out.status, 200);
  const after = await call(u, 'GET', '/api/state');
  assert.equal(after.body.user.signedIn, false);
  assert.ok(!after.body.genesis.apps.some(a => a.id === appId));
  const locked = await call(u, 'POST', '/api/genesis/publish', { appId });
  assert.equal(locked.status, 401);
});

test('password account creation is discoverable and bypasses WorkOS redirect', async () => {
  const fs2 = require('node:fs'); const path2 = require('node:path');
  const read = f => fs2.readFileSync(path2.join(__dirname, '..', f), 'utf8');
  assert.match(read('public/index.html'), /data-auth-toggle="sign-up"[^>]*>Create account/);
  assert.match(read('public/app.js'), /mode:authMode/);
  assert.match(read('public/index.html'), /id="authPassword" type="password"/);
  assert.match(read('public/app.js'), /password:\$\('authPassword'\)\.value/);
  assert.match(read('public/landing.html'), /\/app\?auth=sign-up/);
  assert.match(read('public/landing.html'), /\/app\?auth=sign-in/);
  // Password sign-up creates the private session account (no WorkOS needed).
  const u = jar();
  const up = await call(u, 'POST', '/api/auth/signin', { name: 'New User', email: 'new@example.com', password: 'new-password-1', mode: 'sign-up' });
  assert.equal(up.status, 200); assert.equal(up.body.user.signedIn, true); assert.ok(u.has('genesis_session'));
});

test('password accounts: duplicate, wrong password, email-only and hash storage', async () => {
  const u = jar();
  const up = await call(u, 'POST', '/api/auth/signin',
    { name: 'Pw User', email: 'pw@example.com', password: 'correct-horse-9', mode: 'sign-up' });
  assert.equal(up.status, 200); assert.equal(up.body.user.signedIn, true);
  assert.ok(!JSON.stringify(up.body).includes('correct-horse-9'));
  assert.ok(!JSON.stringify(up.body).match(/"algo":"scrypt"|"salt":"[0-9a-f]+"|"password":\{/));

  const dup = await call(jar(), 'POST', '/api/auth/signin',
    { name: 'Pw User', email: 'pw@example.com', password: 'another-password-1', mode: 'sign-up' });
  assert.equal(dup.status, 409);

  const wrong = await call(jar(), 'POST', '/api/auth/signin',
    { email: 'pw@example.com', password: 'wrong-password-1', mode: 'sign-in' });
  assert.equal(wrong.status, 401);

  // Email alone never signs in any more.
  const emailOnly = await call(jar(), 'POST', '/api/auth/signin',
    { name: 'Pw User', email: 'pw@example.com', mode: 'sign-in' });
  assert.equal(emailOnly.status, 400);

  const short = await call(jar(), 'POST', '/api/auth/signin',
    { email: 'short@example.com', password: 'short', mode: 'sign-up' });
  assert.equal(short.status, 400);

  const back = jar();
  const signin = await call(back, 'POST', '/api/auth/signin',
    { email: 'pw@example.com', password: 'correct-horse-9', mode: 'sign-in' });
  assert.equal(signin.status, 200); assert.equal(signin.body.user.signedIn, true);
  assert.ok(back.has('genesis_session'));

  // State file holds only a scrypt hash, never the plaintext password.
  const raw = fs.readFileSync(process.env.STATE_FILE, 'utf8');
  assert.ok(!raw.includes('correct-horse-9'));
  assert.match(raw, /"algo": "scrypt"/);
});
