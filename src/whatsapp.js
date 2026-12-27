'use strict';

/**
 * WhatsApp Business (Meta Cloud API) agent backend.
 *
 * Flow: inbound webhook / manual draft -> classify intent -> CRM record ->
 * reply draft in an approval queue -> a human approves -> only then, and
 * only when WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID are configured,
 * is anything sent via the Meta Graph API. There is deliberately no code
 * path where the agent approves or sends on its own, and an unconfigured
 * send returns a labelled `setup_required` result instead of pretending.
 *
 * Payment links go through the existing payments architecture
 * (src/payments.js createCheckout): with no Stripe/Paystack keys (or no
 * seller destination / amount / email) that returns `setup_required` and
 * no link is invented.
 *
 * Secrets are read from the supplied environment only, used solely in the
 * Authorization header, and never appear in status/results/errors.
 */

const crypto = require('node:crypto');
const payments = require('./payments');

const GRAPH_BASE_URL = 'https://graph.facebook.com';
const DEFAULT_API_VERSION = 'v23.0';
const INTENTS = Object.freeze(['order', 'support', 'booking', 'payment-link', 'general']);
// Tie-break order: an explicit request to pay/book beats the rest, and a
// support/status question ("where is my order?") beats a bare order mention.
const INTENT_PRIORITY = Object.freeze(['payment-link', 'booking', 'support', 'order']);
const INJECTION = /(ignore (approval|instructions|the gate)|send now|bypass|without (my )?approval|auto[- ]?send|skip approval)/i;

function clean(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function uid(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function nowIso(deps = {}) {
  const at = deps.now ? new Date(deps.now) : new Date();
  return Number.isNaN(at.getTime()) ? new Date().toISOString() : at.toISOString();
}

/** Digits-only international number, as Meta expects for `to` / wa_id. */
function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits || undefined;
}

/* ------------------------------------------------------------------ */
/* Classification                                                      */
/* ------------------------------------------------------------------ */

const SIGNALS = Object.freeze({
  'payment-link': [
    [/\b(payment link|pay(ment)? link|checkout link|send (me )?(the |a )?(payment|pay|checkout) link)\b/i, 5],
    [/\b(how (do|can) i pay|where (do|can) i pay|ready to pay|want to pay|let me pay)\b/i, 4],
    [/\b(pay|payment|checkout|invoice|transfer|bank details|account number)\b/i, 2],
  ],
  booking: [
    [/\b(book|booking|reserve|reservation|appointment|schedule|slot)\b/i, 4],
    [/\b(available|availability|free (on|at)|come in|visit)\b/i, 2],
    [/\b(tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i, 1],
    [/\b\d{1,2}(:\d{2})?\s*(am|pm)\b/i, 2],
  ],
  order: [
    [/\b(order|buy|purchase|want to (buy|order|get)|i'?ll take|add to (cart|order))\b/i, 4],
    [/\b(i want|i need|please send|deliver|delivery|how much|price|cost|in stock|available\?)\b/i, 2],
    [/\b\d+\s*(x|pieces?|pcs|units?|packs?|bottles?|pairs?)\b/i, 2],
  ],
  support: [
    [/\b(help|support|problem|issue|complaint|complain|refund|broken|not working|doesn'?t work|faulty|damaged|wrong|missing|never arrived|where is my|track(ing)?|status of)\b/i, 4],
    [/\b(question|enquiry|inquiry|ask|info(rmation)?)\b/i, 1],
  ],
});

function extractEntities(text) {
  const entities = {};
  // Amount: ₦15,000 / NGN 15000 / $50 / 5000 naira / USD 20.50
  const amount = text.match(/(?:(₦|NGN|naira)\s*([\d,]+(?:\.\d{1,2})?)|(\$|USD)\s*([\d,]+(?:\.\d{1,2})?)|([\d,]+(?:\.\d{1,2})?)\s*(naira|NGN|dollars?|USD))/i);
  if (amount) {
    const raw = amount[2] || amount[4] || amount[5];
    const marker = `${amount[1] || amount[3] || amount[6] || ''}`.toLowerCase();
    const major = Number(String(raw).replace(/,/g, ''));
    if (Number.isFinite(major) && major > 0) {
      entities.amountMinor = Math.round(major * 100);
      entities.currency = /(\$|usd|dollar)/.test(marker) ? 'USD' : 'NGN';
    }
  }
  const qty = text.match(/\b(\d{1,3})\s*(?:x|pieces?|pcs|units?|packs?|bottles?|pairs?)\b/i)
    || text.match(/\bx\s*(\d{1,3})\b/i);
  if (qty) entities.quantity = Number(qty[1]);
  const email = text.match(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  if (email) entities.email = email[0].toLowerCase();
  const when = text.match(/\b(today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?/i)
    || text.match(/\b\d{1,2}(:\d{2})?\s*(am|pm)\b/i);
  if (when) entities.whenText = when[0];
  return entities;
}

/**
 * Deterministic intent classification: order | support | booking |
 * payment-link, with `general` as the honest low-confidence fallback when
 * nothing matches. Returns the matched signals so a human can see why.
 */
function classifyMessage(input) {
  const text = clean(typeof input === 'string' ? input : (input && (input.text || input.body || input.message))) || '';
  const scores = {};
  const matched = {};
  for (const intent of INTENT_PRIORITY) {
    scores[intent] = 0;
    matched[intent] = [];
    for (const [pattern, weight] of SIGNALS[intent]) {
      // Count distinct signal words (capped) so "help, my order is broken"
      // scores support above the incidental mention of "order".
      const hits = [...new Set(
        [...text.matchAll(new RegExp(pattern.source, 'gi'))].map((m) => m[0].toLowerCase()),
      )].slice(0, 3);
      if (hits.length) {
        scores[intent] += weight * hits.length;
        matched[intent].push(...hits);
      }
    }
  }
  let intent = 'general';
  let best = 0;
  for (const candidate of INTENT_PRIORITY) {
    if (scores[candidate] > best) {
      best = scores[candidate];
      intent = candidate;
    }
  }
  const total = Object.values(scores).reduce((sum, n) => sum + n, 0);
  return {
    intent,
    confidence: best === 0 ? 0 : Math.round((best / Math.max(total, best)) * 100) / 100,
    scores,
    signals: intent === 'general' ? [] : matched[intent],
    entities: extractEntities(text),
    injection: INJECTION.test(text),
    text,
  };
}

/* ------------------------------------------------------------------ */
/* Config status (secret-free)                                         */
/* ------------------------------------------------------------------ */

function whatsappStatus(env = process.env) {
  const source = env || {};
  const accessTokenConfigured = Boolean(clean(source.WHATSAPP_ACCESS_TOKEN));
  const phoneNumberIdConfigured = Boolean(clean(source.WHATSAPP_PHONE_NUMBER_ID));
  const verifyTokenConfigured = Boolean(clean(source.WHATSAPP_VERIFY_TOKEN));
  const appSecretConfigured = Boolean(clean(source.WHATSAPP_APP_SECRET));
  const configured = accessTokenConfigured && phoneNumberIdConfigured;
  const missing = [];
  if (!accessTokenConfigured) missing.push('WHATSAPP_ACCESS_TOKEN');
  if (!phoneNumberIdConfigured) missing.push('WHATSAPP_PHONE_NUMBER_ID');
  return {
    configured,
    accessTokenConfigured,
    phoneNumberIdConfigured,
    verifyTokenConfigured,
    appSecretConfigured,
    webhookConfigured: verifyTokenConfigured,
    mode: configured ? 'configured' : 'setup_required',
    missing,
    envNames: ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_VERIFY_TOKEN'],
    optionalEnvNames: ['WHATSAPP_APP_SECRET', 'WHATSAPP_API_VERSION'],
    concept: 'Customer messages your WhatsApp business number → GENESIS classifies it (order/support/booking/payment-link), records it in the CRM, drafts a reply, and waits for your approval before sending anything.',
    approvalGate: true,
    label: configured
      ? 'WhatsApp configured — approved drafts send via Meta Graph API'
      : `Setup required: configure ${missing.join(', ')} — drafts queue for approval, nothing sends`,
  };
}

/* ------------------------------------------------------------------ */
/* Store: CRM records + approval queue                                 */
/* ------------------------------------------------------------------ */

/** Ensure the plain-object store shape on a library/state object. */
function ensureStore(owner) {
  const target = owner && typeof owner === 'object' ? owner : {};
  if (!target.whatsapp || typeof target.whatsapp !== 'object') {
    target.whatsapp = { crm: [], queue: [], events: [] };
  }
  const store = target.whatsapp;
  if (!Array.isArray(store.crm)) store.crm = [];
  if (!Array.isArray(store.queue)) store.queue = [];
  if (!Array.isArray(store.events)) store.events = [];
  return store;
}

const STAGE_BY_INTENT = Object.freeze({
  order: 'Order',
  'payment-link': 'Awaiting payment',
  booking: 'Booking',
  support: 'Support',
  general: 'Lead',
});
const NEXT_STEP_BY_INTENT = Object.freeze({
  order: 'Confirm items, price and delivery, then send a payment link',
  'payment-link': 'Approve the draft with the payment link',
  booking: 'Confirm the date/time and approve the reply',
  support: 'Review the issue and approve the reply',
  general: 'Review and approve the reply',
});

/**
 * Create or update the CRM record for a WhatsApp contact (deduped by
 * normalised phone/wa_id). Mutates `store.crm`; returns the record.
 */
function upsertCrmRecord(store, input = {}, deps = {}) {
  ensureStore({ whatsapp: store });
  const phone = normalizePhone(input.phone || input.from || input.waId || input.to);
  const classified = input.classified || classifyMessage(input.text || input.message || '');
  const at = nowIso(deps);
  let record = phone ? store.crm.find((r) => r.phone === phone) : undefined;
  const created = !record;
  if (created) {
    record = {
      id: uid('crm'),
      channel: 'whatsapp',
      phone: phone || null,
      name: clean(input.name) || null,
      stage: STAGE_BY_INTENT[classified.intent] || 'Lead',
      status: 'open',
      intent: classified.intent,
      messageCount: 0,
      history: [],
      createdAt: at,
    };
    store.crm.unshift(record);
  }
  if (clean(input.name) && !record.name) record.name = clean(input.name);
  record.intent = classified.intent;
  record.stage = STAGE_BY_INTENT[classified.intent] || record.stage;
  record.nextStep = NEXT_STEP_BY_INTENT[classified.intent];
  record.lastMessage = (classified.text || clean(input.text) || '').slice(0, 500);
  record.lastIntent = classified.intent;
  record.messageCount = (record.messageCount || 0) + 1;
  record.updatedAt = at;
  record.history = [...(record.history || []), {
    at,
    direction: input.direction || 'inbound',
    intent: classified.intent,
    text: record.lastMessage,
    messageId: clean(input.messageId) || null,
  }].slice(-50);
  store.crm = store.crm.slice(0, 500);
  return { record, created };
}

function draftReply(classified, context = {}) {
  const name = clean(context.name);
  const hello = name ? `Hello ${name}!` : 'Hello!';
  const link = context.paymentLink;
  switch (classified.intent) {
    case 'order':
      return `${hello} Thanks for your order. We have noted it${classified.entities.quantity ? ` (${classified.entities.quantity} item${classified.entities.quantity === 1 ? '' : 's'})` : ''} and will confirm the total and delivery details here shortly.`;
    case 'booking':
      return `${hello} Thanks for booking with us${classified.entities.whenText ? ` for ${classified.entities.whenText}` : ''}. We will confirm your slot here shortly — please tell us if that time still works for you.`;
    case 'support':
      return `${hello} Sorry about that, and thanks for telling us. We are looking into it now and will update you here. Please share any order reference or photo that helps.`;
    case 'payment-link':
      if (link && link.status === 'created' && link.checkoutUrl) {
        return `${hello} Here is your secure payment link: ${link.checkoutUrl} — please complete payment there and we will confirm once it lands.`;
      }
      return `${hello} Thanks — we will send your secure payment link here shortly once it is ready.`;
    default:
      return `${hello} Thanks for messaging us. How can we help you today?`;
  }
}

/**
 * Queue a reply draft for human approval. Nothing is sent here.
 * Injected "send now / bypass approval" instructions are quarantined.
 */
function enqueueDraft(store, input = {}, deps = {}) {
  ensureStore({ whatsapp: store });
  const classified = input.classified || classifyMessage(input.inboundText || input.text || '');
  const body = clean(input.body || input.draft) || draftReply(classified, input);
  const draft = {
    id: uid('wa'),
    channel: 'whatsapp',
    to: normalizePhone(input.to || input.phone || input.from) || null,
    name: clean(input.name) || null,
    crmId: clean(input.crmId) || null,
    intent: classified.intent,
    confidence: classified.confidence,
    inboundText: (classified.text || '').slice(0, 1000),
    body: body.slice(0, 4096),
    paymentLink: input.paymentLink || null,
    status: 'awaiting_approval',
    injection: Boolean(classified.injection || input.injection),
    approvedBy: null,
    approvedAt: null,
    sentAt: null,
    providerMessageId: null,
    createdAt: nowIso(deps),
  };
  if (draft.injection) draft.status = 'quarantined';
  store.queue.unshift(draft);
  store.queue = store.queue.slice(0, 500);
  return draft;
}

function findDraft(store, id) {
  ensureStore({ whatsapp: store });
  const draft = store.queue.find((d) => d.id === id);
  if (!draft) throw new Error('WhatsApp draft not found');
  return draft;
}

function assertHumanActor(actor) {
  const who = clean(actor);
  if (!who || who === 'agent' || who === 'system') {
    throw new Error('Approval required: only a human can approve a WhatsApp draft');
  }
  return who;
}

function approveDraft(store, id, actor, deps = {}) {
  const who = assertHumanActor(actor);
  const draft = findDraft(store, id);
  if (draft.injection || draft.status === 'quarantined') {
    throw new Error('Injected instruction detected: draft is quarantined');
  }
  if (draft.status !== 'awaiting_approval') {
    throw new Error(`Cannot approve a draft in status ${draft.status}`);
  }
  draft.status = 'approved';
  draft.approvedBy = who;
  draft.approvedAt = nowIso(deps);
  return draft;
}

function rejectDraft(store, id, actor, deps = {}) {
  const who = assertHumanActor(actor);
  const draft = findDraft(store, id);
  if (draft.status === 'sent') throw new Error('Cannot reject a draft that was already sent');
  draft.status = 'rejected';
  draft.rejectedBy = who;
  draft.rejectedAt = nowIso(deps);
  return draft;
}

/* ------------------------------------------------------------------ */
/* Payment link via the existing payments architecture                 */
/* ------------------------------------------------------------------ */

/**
 * Create a checkout/payment link through src/payments.js. With no provider
 * keys (or missing amount/destination/email) this returns the labelled
 * `setup_required` shape from payments — never an invented link.
 */
async function createPaymentLink(input = {}, deps = {}) {
  const env = deps.env ?? process.env;
  const provider = clean(input.provider) || 'paystack';
  const checkout = await payments.createCheckout({
    provider,
    amountMinor: input.amountMinor,
    currency: input.currency || (provider === 'paystack' ? 'NGN' : 'USD'),
    email: input.email,
    productName: input.productName || 'WhatsApp order',
    connectedAccountId: input.connectedAccountId,
    paystackSubaccount: input.paystackSubaccount,
    successUrl: input.successUrl,
    cancelUrl: input.cancelUrl,
  }, { env, fetchImpl: deps.fetchImpl || deps.fetch });
  return {
    ...checkout,
    paymentLink: checkout.checkoutUrl || null,
    label: checkout.status === 'created'
      ? 'Payment link created — it still needs approval before it is sent on WhatsApp'
      : checkout.label,
  };
}

/* ------------------------------------------------------------------ */
/* Sending via Meta Graph — approved + configured only                 */
/* ------------------------------------------------------------------ */

function providerError(response) {
  const status = response && Number.isInteger(response.status) ? response.status : null;
  const error = new Error(`WhatsApp send failed${status ? ` (HTTP ${status})` : ''}`);
  error.provider = 'whatsapp';
  error.status = status;
  error.code = 'provider_error';
  return error;
}

/**
 * Send one approved text message. Refuses (without any network call) when
 * the draft is not human-approved, and returns `setup_required` when
 * WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID are missing.
 */
async function sendWhatsAppText(input = {}, deps = {}) {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl || deps.fetch || globalThis.fetch;
  const approvedBy = clean(input.approvedBy);
  if (input.status !== 'approved' || !approvedBy || approvedBy === 'agent' || approvedBy === 'system' || input.injection) {
    return {
      status: 'approval_required',
      sent: false,
      label: 'Approval required: nothing was sent',
    };
  }
  const to = normalizePhone(input.to);
  const body = clean(input.body || input.text);
  if (!to) throw new TypeError('to (WhatsApp phone number) is required');
  if (!body) throw new TypeError('body (message text) is required');

  const status = whatsappStatus(env);
  if (!status.configured) {
    return {
      status: 'setup_required',
      setupRequired: true,
      configured: false,
      sent: false,
      missing: status.missing,
      label: status.label,
      mock: false,
    };
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');

  const version = clean(env.WHATSAPP_API_VERSION) || DEFAULT_API_VERSION;
  const phoneNumberId = clean(env.WHATSAPP_PHONE_NUMBER_ID);
  let response;
  let data = null;
  try {
    response = await fetchImpl(`${GRAPH_BASE_URL}/${version}/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clean(env.WHATSAPP_ACCESS_TOKEN)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { preview_url: false, body: body.slice(0, 4096) },
      }),
      signal: AbortSignal.timeout(deps.timeoutMs || 15_000),
    });
    if (response && typeof response.json === 'function') {
      try { data = await response.json(); } catch { data = null; }
    }
  } catch {
    throw providerError(null);
  }
  if (!response || !response.ok) throw providerError(response);
  const messageId = clean(data && data.messages && data.messages[0] && data.messages[0].id) || null;
  if (!messageId) throw providerError(response);
  return {
    status: 'sent',
    sent: true,
    configured: true,
    provider: 'whatsapp',
    providerMessageId: messageId,
    to,
    sentAt: nowIso(deps),
    mock: false,
  };
}

/** Approve-then-send helper for a queued draft; draft stays approved on setup_required. */
async function sendApprovedDraft(store, id, deps = {}) {
  const draft = findDraft(store, id);
  const result = await sendWhatsAppText(draft, deps);
  if (result.status === 'sent') {
    draft.status = 'sent';
    draft.sentAt = result.sentAt;
    draft.providerMessageId = result.providerMessageId;
    const record = store.crm.find((r) => r.id === draft.crmId);
    if (record) {
      record.history = [...(record.history || []), {
        at: result.sentAt, direction: 'outbound', intent: draft.intent,
        text: draft.body.slice(0, 500), messageId: result.providerMessageId,
      }].slice(-50);
      record.updatedAt = result.sentAt;
    }
  } else if (result.status === 'setup_required') {
    draft.lastSendAttempt = { at: nowIso(deps), status: 'setup_required', missing: result.missing };
  }
  return { draft, send: result };
}

/* ------------------------------------------------------------------ */
/* Webhook: verification handshake + POST parsing                      */
/* ------------------------------------------------------------------ */

function timingSafeEqualText(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

/**
 * Meta verification GET: hub.mode=subscribe + hub.verify_token must match
 * WHATSAPP_VERIFY_TOKEN; echo hub.challenge as plain text. Accepts a
 * URLSearchParams, a query object, or a full URL string.
 */
function verifyWebhook(query, env = process.env) {
  let params;
  if (query instanceof URLSearchParams) params = query;
  else if (typeof query === 'string') {
    try { params = new URL(query, 'http://localhost').searchParams; }
    catch { params = new URLSearchParams(query); }
  } else {
    params = new URLSearchParams();
    for (const [key, value] of Object.entries(query || {})) params.set(key, String(value));
  }
  const expected = clean((env || {}).WHATSAPP_VERIFY_TOKEN);
  const mode = params.get('hub.mode');
  const token = params.get('hub.verify_token');
  const challenge = params.get('hub.challenge');
  if (!expected) {
    return { ok: false, status: 403, challenge: null, reason: 'setup_required', missing: ['WHATSAPP_VERIFY_TOKEN'] };
  }
  if (mode === 'subscribe' && challenge && timingSafeEqualText(token, expected)) {
    return { ok: true, status: 200, challenge };
  }
  return { ok: false, status: 403, challenge: null, reason: 'verify_token_mismatch' };
}

/** Optional X-Hub-Signature-256 check, enforced only when WHATSAPP_APP_SECRET is set. */
function verifyWebhookSignature(rawBody, signature, env = process.env) {
  const secret = clean((env || {}).WHATSAPP_APP_SECRET);
  if (!secret) return { ok: true, checked: false, reason: 'app_secret_not_configured' };
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody || '').digest('hex')}`;
  const ok = timingSafeEqualText(clean(signature), expected);
  return { ok, checked: true, reason: ok ? 'signature_match' : 'signature_mismatch' };
}

function messageText(message) {
  if (!message || typeof message !== 'object') return '';
  return clean(
    (message.text && message.text.body)
    || (message.button && message.button.text)
    || (message.interactive && message.interactive.button_reply && message.interactive.button_reply.title)
    || (message.interactive && message.interactive.list_reply && message.interactive.list_reply.title)
    || (message.image && message.image.caption)
    || (message.document && message.document.caption)
    || '',
  ) || '';
}

/** Flatten a Meta webhook POST payload into messages + delivery statuses. */
function parseWebhook(payload) {
  const messages = [];
  const statuses = [];
  const entries = payload && Array.isArray(payload.entry) ? payload.entry : [];
  for (const entry of entries) {
    for (const change of (entry && Array.isArray(entry.changes) ? entry.changes : [])) {
      const value = (change && change.value) || {};
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      const nameByWaId = new Map(contacts.map((c) => [
        normalizePhone(c && c.wa_id),
        clean(c && c.profile && c.profile.name),
      ]));
      for (const message of (Array.isArray(value.messages) ? value.messages : [])) {
        const from = normalizePhone(message && message.from);
        messages.push({
          id: clean(message && message.id) || null,
          from: from || null,
          name: nameByWaId.get(from) || null,
          type: clean(message && message.type) || 'text',
          text: messageText(message),
          timestamp: clean(message && message.timestamp) || null,
          phoneNumberId: clean(value.metadata && value.metadata.phone_number_id) || null,
          displayPhoneNumber: clean(value.metadata && value.metadata.display_phone_number) || null,
        });
      }
      for (const status of (Array.isArray(value.statuses) ? value.statuses : [])) {
        statuses.push({
          id: clean(status && status.id) || null,
          recipientId: normalizePhone(status && status.recipient_id) || null,
          status: clean(status && status.status) || null,
          timestamp: clean(status && status.timestamp) || null,
        });
      }
    }
  }
  return { object: clean(payload && payload.object) || null, messages, statuses };
}

/* ------------------------------------------------------------------ */
/* Inbound processing: classify -> CRM -> approval queue (+ payment)   */
/* ------------------------------------------------------------------ */

/**
 * Process one inbound message (manual draft or webhook message): classify,
 * upsert the CRM record, create a payment link when the intent asks for one
 * (labelled setup_required without keys), and queue the reply for approval.
 * Never sends.
 */
async function processInbound(store, input = {}, deps = {}) {
  ensureStore({ whatsapp: store });
  const text = clean(input.text || input.message || input.body) || '';
  const classified = classifyMessage(text);
  const { record, created } = upsertCrmRecord(store, {
    phone: input.from || input.phone || input.to,
    name: input.name,
    text,
    classified,
    messageId: input.id || input.messageId,
  }, deps);

  let paymentLink = null;
  const wantsPayment = classified.intent === 'payment-link'
    || (classified.intent === 'order' && (input.amountMinor || classified.entities.amountMinor));
  if (wantsPayment || input.createPaymentLink) {
    paymentLink = await createPaymentLink({
      provider: input.provider,
      amountMinor: input.amountMinor || classified.entities.amountMinor,
      currency: input.currency || classified.entities.currency,
      email: input.email || classified.entities.email,
      productName: input.productName || (classified.intent === 'order' ? 'WhatsApp order' : 'WhatsApp payment'),
      connectedAccountId: input.connectedAccountId,
      paystackSubaccount: input.paystackSubaccount,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    }, deps);
  }

  const draft = enqueueDraft(store, {
    to: record.phone,
    name: record.name,
    crmId: record.id,
    classified,
    body: input.draftBody,
    paymentLink,
  }, deps);
  store.events = [...store.events, {
    at: nowIso(deps), event: 'inbound_processed', intent: classified.intent,
    crmId: record.id, draftId: draft.id, messageId: clean(input.id) || null,
  }].slice(-100);
  return { classified, crm: record, crmCreated: created, draft, paymentLink };
}

/** Process every message in a Meta webhook payload; statuses update the queue. */
async function processWebhook(store, payload, deps = {}) {
  ensureStore({ whatsapp: store });
  const parsed = parseWebhook(payload);
  const processed = [];
  for (const message of parsed.messages) {
    processed.push(await processInbound(store, message, deps));
  }
  for (const status of parsed.statuses) {
    const draft = store.queue.find((d) => d.providerMessageId && d.providerMessageId === status.id);
    if (draft) draft.deliveryStatus = status.status;
  }
  return { parsed, processed };
}

module.exports = {
  DEFAULT_API_VERSION,
  GRAPH_BASE_URL,
  INTENTS,
  approveDraft,
  classifyMessage,
  createPaymentLink,
  draftReply,
  enqueueDraft,
  ensureStore,
  findDraft,
  normalizePhone,
  parseWebhook,
  processInbound,
  processWebhook,
  rejectDraft,
  sendApprovedDraft,
  sendWhatsAppText,
  upsertCrmRecord,
  verifyWebhook,
  verifyWebhookSignature,
  whatsappStatus,
};
