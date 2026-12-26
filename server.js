'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { runDemo } = require('./src/agent');
const { transition } = require('./src/approvalGate');
const { transcribe } = require('./src/deepgram');
const { createMemory } = require('./src/memory');

const memory = createMemory(process.env.STATE_FILE || undefined);
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.svg':'image/svg+xml' };

function json(res, code, body) { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); }
function readBody(req) { return new Promise((resolve, reject) => { let d=''; req.on('data', c => { d += c; if (d.length > 1e6) reject(new Error('Too large')); }); req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { reject(new Error('Bad JSON')); } }); }); }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, service: 'approval-gated-voice-career-agent', deepgram: process.env.DEEPGRAM_CONNECTOR_URL ? 'connector' : 'mock' });
    if (url.pathname === '/api/state' && req.method === 'GET') return json(res, 200, memory.load());
    if (url.pathname === '/api/reset' && req.method === 'POST') return json(res, 200, memory.reset());
    if (url.pathname === '/api/run' && req.method === 'POST') {
      const body = await readBody(req);
      const heard = await transcribe({ transcript: body.transcript, audioBase64: body.audioBase64 });
      const result = runDemo(heard.transcript, { name: 'Emmanuel' });
      const state = memory.update(s => {
        s.preferences = result.prefs; s.draft = result.draft; s.runs += 1;
        s.audit = [...s.audit, ...result.audit].slice(-50);
      });
      return json(res, 200, { heard, ...result, runs: state.runs });
    }
    if (url.pathname === '/api/approve' && req.method === 'POST') {
      const state = memory.load();
      const draft = transition(state.draft, 'approve', 'princeflexzy');
      memory.update(s => { s.draft = draft; s.audit.push({ event:'approved_by_human', at:new Date().toISOString() }); });
      return json(res, 200, { draft });
    }
    if (url.pathname === '/api/send' && req.method === 'POST') {
      const body = await readBody(req);
      const state = memory.load();
      // Simulated send only — this demo never contacts a real recipient.
      const draft = transition(state.draft, 'send', body.actor || 'princeflexzy');
      memory.update(s => { s.draft = draft; s.audit.push({ event:'sent_simulated', at:new Date().toISOString() }); });
      return json(res, 200, { draft, simulated: true });
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(PUBLIC, path.normalize(file));
    if (!full.startsWith(PUBLIC) || !fs.existsSync(full)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(full)] || 'application/octet-stream' });
    return res.end(fs.readFileSync(full));
  } catch (e) { return json(res, 400, { error: e.message }); }
});
if (require.main === module) server.listen(process.env.PORT || 4173, () => console.log(`Hack-mas agent on http://localhost:${process.env.PORT || 4173}`));
module.exports = { server, memory };
