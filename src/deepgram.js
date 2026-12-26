'use strict';
/**
 * Deepgram connector adapter.
 *
 * On Fly, the Sprites Deepgram connector brokers the API key — the key never
 * lives on the Sprite and never appears in this codebase. Locally (and while
 * Fly compute is pending) this adapter runs in explicit mock mode so the demo
 * is honest: transcripts are labelled mock, never passed off as Deepgram.
 *
 * Real mode: set DEEPGRAM_CONNECTOR_URL to the connector endpoint. No key is
 * read from the environment here by design.
 */
async function transcribe(input = {}, deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const connectorUrl = deps.connectorUrl ?? process.env.DEEPGRAM_CONNECTOR_URL;
  if (connectorUrl) {
    const res = await fetchImpl(connectorUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ audioBase64: input.audioBase64 || null, model: 'nova-3', smart_format: true }),
      signal: AbortSignal.timeout(deps.timeoutMs || 15000),
    });
    if (!res.ok) throw new Error(`Deepgram connector error ${res.status}`);
    const data = await res.json();
    const alt = data?.results?.channels?.[0]?.alternatives?.[0] || {};
    return { transcript: alt.transcript || '', confidence: alt.confidence ?? null, provider: 'deepgram-connector', mock: false };
  }
  // Mock mode: accept a typed/preset transcript and label it clearly.
  const transcript = String(input.transcript || '').trim();
  if (!transcript) throw new Error('Mock transcription needs a transcript (no Deepgram connector configured)');
  return { transcript, confidence: 0.98, provider: 'deepgram-mock', mock: true };
}
module.exports = { transcribe };
