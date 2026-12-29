'use strict';

// Server wiring for WhatsApp + Runware. STATE_FILE is pointed at a temp dir
// before server.js loads so the real workspace state is never touched, and
// provider env is cleared so every send/generation must label setup/fallback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.STATE_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'genesis-wa-')), 'state.json');
for (const name of [
  'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET',
  'RUNWARE_API_KEY', 'RUNWARE_IMAGE_MODEL', 'RUNWARE_VIDEO_MODEL',
  'PAYSTACK_SECRET_KEY',
]) delete process.env[name];
process.env.WHATSAPP_VERIFY_TOKEN = 'test_verify_token';
process.env.WHATSAPP_OWNER_EMAIL='owner@example.com';
process.env.GENESIS_ADMIN_EMAILS='owner@example.com';
for (const n of ['WORKOS_API_KEY','WORKOS_CLIENT_ID','WORKOS_CONNECTOR_URL']) delete process.env[n];
let sessionCookie='';

const { server } = require('../server');

let base;
test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function call(method, pathname, body) {
  const res = await fetch(base + pathname, {
    method,
    headers: { 'content-type': 'application/json', ...(sessionCookie?{cookie:sessionCookie}:{}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const sess = setCookie.find(c=>c.startsWith('genesis_session='));
  if (sess) sessionCookie = sess.split(';')[0];
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* plain-text challenge */ }
  return { status: res.status, text, body: parsed };
}

test('GET /api/whatsapp + /api/runware report setup_required / fallback honestly', async () => {
  const wa = await call('GET', '/api/whatsapp');
  assert.equal(wa.status, 200);
  assert.equal(wa.body.configured, false);
  assert.equal(wa.body.mode, 'setup_required');
  assert.equal(wa.body.approvalGate, true);
  assert.equal(wa.body.missing, undefined); // env names never shown to users

  const rwGuest = await call('GET', '/api/runware');
  assert.equal(rwGuest.status, 401); // provider internals are team-only

  const guestStatus = await call('GET', '/api/config/status');
  assert.equal(guestStatus.status, 401); // providers hidden from public
  await call('POST', '/api/auth/signin', { name:'Owner', email:'owner@example.com', password:'owner-password-1', mode:'sign-up' });
  const rw = await call('GET', '/api/runware'); // owner is platform admin in this test
  assert.equal(rw.status, 200);
  assert.equal(rw.body.configured, false);
  assert.equal(rw.body.mode, 'fallback');
  const status = await call('GET', '/api/config/status');
  assert.equal(status.body.whatsapp.mode, 'setup_required');
  assert.equal(status.body.runware.mode, 'fallback');
  assert.ok(status.body.envNames.includes('RUNWARE_API_KEY'));
});

test('webhook verify GET echoes challenge only with the right token', async () => {
  const ok = await call('GET', '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=test_verify_token&hub.challenge=98765');
  assert.equal(ok.status, 200);
  assert.equal(ok.text, '98765');
  const bad = await call('GET', '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=98765');
  assert.equal(bad.status, 403);
});

test('webhook POST classifies, records CRM, queues approval; approve labels setup_required', async () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '111', display_phone_number: '15550001111' },
          contacts: [{ profile: { name: 'Ada' }, wa_id: '2348012345678' }],
          messages: [{ from: '2348012345678', id: 'wamid.in1', type: 'text', text: { body: 'Please send the payment link for ₦20,000' } }],
        },
      }],
    }],
  };
  const posted = await call('POST', '/api/whatsapp/webhook', payload);
  assert.equal(posted.status, 200);
  assert.equal(posted.body.received, 1);
  assert.equal(posted.body.processed[0].intent, 'payment-link');
  assert.equal(posted.body.processed[0].draftStatus, 'awaiting_approval');
  assert.equal(posted.body.processed[0].paymentLink.status, 'setup_required');
  assert.equal(posted.body.processed[0].paymentLink.checkoutUrl, null);
  const draftId = posted.body.processed[0].draftId;

  sessionCookie=''; // back to guest for the queue gate check
  const guestQueue = await call('GET', '/api/whatsapp/queue');
  assert.equal(guestQueue.status, 401);
  const signin = await call('POST', '/api/auth/signin', { name:'Owner', email:'owner@example.com', password:'owner-password-1', mode:'sign-in' });
  assert.equal(signin.body.user.signedIn, true);
  const queue = await call('GET', '/api/whatsapp/queue');
  assert.equal(queue.body.crm.length, 1);
  assert.equal(queue.body.crm[0].name, 'Ada');
  assert.equal(queue.body.queue.length, 1);

  // Agent cannot approve its own draft, even via the API.
  const agentApprove = await call('POST', '/api/whatsapp/approve', { draftId, actor: 'agent' });
  assert.equal(agentApprove.status, 400);

  const approved = await call('POST', '/api/whatsapp/approve', { draftId, actor: 'owner' });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.draft.status, 'approved');
  assert.equal(approved.body.send.status, 'setup_required');
  assert.equal(approved.body.send.sent, false);
  assert.match(approved.body.note, /not switched on|nothing was sent/i);
});

test('whatsapp draft endpoint is plan-gated on the free plan', async () => {
  const out = await call('POST', '/api/whatsapp/draft', { message: 'I want to order 2 pieces' });
  assert.equal(out.status, 400);
  assert.match(out.body.error, /higher plan/);
});
