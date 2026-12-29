'use strict';
/**
 * GENESIS publishing — public, read-only snapshots and portable exports.
 *
 * Security model: everything public flows through publicApp(), a strict
 * whitelist. Prompts, history, snapshots, reminders, pending actions,
 * owner/privacy metadata and any credential-looking record fields never
 * leave through a public page, JSON export or ZIP. No dependencies.
 */
const crypto = require('node:crypto');
const dns = require('node:dns');
const { domainToASCII } = require('node:url');

/* ------------------------------------------------------------------ slugs */
const RESERVED_SLUGS = new Set([
  'admin', 'api', 'app', 'apps', 'assets', 'auth', 'dashboard', 'genesis',
  'health', 'help', 'login', 'logout', 'p', 'pricing', 'privacy', 'public',
  'settings', 'signup', 'static', 'support', 'terms', 'www',
]);
const MAX_SLUG = 48;

function slugify(input) {
  const slug = String(input ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')        // strip accents: Café -> Cafe
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, '');
  return slug || 'app';
}

function takenSet(taken) {
  const out = new Set();
  const add = (v) => {
    if (v == null) return;
    if (typeof v === 'string') out.add(slugify(v));
    else if (typeof v === 'object' && v.slug) out.add(slugify(v.slug));
  };
  if (!taken) return out;
  if (taken instanceof Map) { for (const k of taken.keys()) add(k); }
  else if (taken instanceof Set || Array.isArray(taken)) { for (const v of taken) add(v); }
  else if (typeof taken === 'object') { for (const k of Object.keys(taken)) if (taken[k]) add(k); }
  return out;
}

/**
 * Return a unique, non-reserved slug for `app` and set app.slug to it.
 * `taken` may be an Array/Set/Map/object of slugs, or an array of apps.
 * An existing valid, free slug is kept (stable URLs across re-publishes);
 * collisions get -2, -3, … suffixes.
 */
function ensureSlug(app, taken) {
  if (!app || typeof app !== 'object') throw new TypeError('ensureSlug needs an app object');
  const used = takenSet(taken);
  // The app's own current slug does not collide with itself when `taken`
  // is a list of apps that includes this app.
  const own = app.slug ? slugify(app.slug) : null;
  if (Array.isArray(taken) && taken.includes(app) && own) used.delete(own);

  const base = own && app.slug === own ? own : slugify(app.title || app.name || 'app');
  let candidate = base;
  for (let n = 2; RESERVED_SLUGS.has(candidate) || used.has(candidate); n += 1) {
    const suffix = `-${n}`;
    candidate = base.slice(0, MAX_SLUG - suffix.length).replace(/-+$/g, '') + suffix;
  }
  app.slug = candidate;
  return candidate;
}

/* ------------------------------------------------------- public snapshot */
const SENSITIVE_KEY = /(pass(word)?|secret|token|api[-_]?key|credential|auth|cookie|session|private|owner|email|phone|address|ssn|bvn|bank|card)/i;
const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

function cleanText(value, max = 500) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}
function cleanValue(value) {
  if (value == null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return cleanText(value);
  return ''; // objects/arrays/functions never cross into the public snapshot
}
function cleanList(value, maxItems = 32) {
  const seen = new Set(); const out = [];
  for (const item of Array.isArray(value) ? value : []) {
    const s = cleanText(item, 80);
    if (s && !SENSITIVE_KEY.test(s) && !seen.has(s.toLowerCase())) {
      seen.add(s.toLowerCase()); out.push(s);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/**
 * Sanitized, read-only public view of an app (deep-frozen whitelist copy).
 * The caller decides *whether* to publish; this decides *what* can be seen.
 */
function publicApp(app) {
  if (!app || typeof app !== 'object') throw new TypeError('publicApp needs an app object');
  const fields = cleanList(app.fields);
  const records = (Array.isArray(app.records) ? app.records : []).slice(0, 1000).map((record) => {
    const out = {};
    if (record && typeof record === 'object') {
      if (record.id != null) out.id = cleanText(record.id, 80);
      const keys = fields.length ? fields
        : Object.keys(record).filter((k) => k !== 'id' && !SENSITIVE_KEY.test(k));
      for (const key of keys) {
        if (!SENSITIVE_KEY.test(key) && key in record) out[key] = cleanValue(record[key]);
      }
    }
    return out;
  });
  const metrics = (Array.isArray(app.metrics) ? app.metrics : []).slice(0, 8)
    .filter((m) => m && typeof m === 'object')
    .map((m) => ({ label: cleanText(m.label, 60), value: cleanValue(m.value) }))
    .filter((m) => m.label);
  return deepFreeze({
    slug: app.slug ? slugify(app.slug) : slugify(app.title || 'app'),
    title: cleanText(app.title || 'Untitled app', 120) || 'Untitled app',
    kind: cleanText(app.kind, 40),
    kindLabel: cleanText(app.kindLabel, 60),
    description: cleanText(app.description, 280),
    accent: HEX_COLOUR.test(app.accent || '') ? app.accent.toLowerCase() : '#7c5cff',
    theme: cleanText(app.theme, 40),
    fields,
    stages: cleanList(app.stages),
    records,
    metrics,
    version: Number.isFinite(+app.version) ? +app.version : 1,
    readOnly: true,
    public: true,
  });
}

/* ------------------------------------------------------------------- HTML */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function labelFor(field) {
  return String(field).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
function displayValue(value) {
  if (value === true) return '✓ Done';
  if (value === false) return '○ Open';
  if (value === '' || value == null) return '—';
  return String(value);
}
function publicUrl(app, baseUrl) {
  if (!baseUrl) return '';
  const base = String(baseUrl).trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(base)) return '';
  return base.endsWith(`/${app.slug}`) ? base : `${base}/a/${app.slug}`;
}

/** Beautiful, fully standalone (no external assets) read-only public page. */
function renderPublicHtml(app, baseUrl, opts = {}) {
  const preview = Boolean(opts && opts.preview);
  const pub = publicApp(app);
  const url = publicUrl(pub, baseUrl);
  const fields = pub.fields.length ? pub.fields
    : [...new Set(pub.records.flatMap((r) => Object.keys(r).filter((k) => k !== 'id')))];
  const stageCounts = pub.stages.map((s) => ({
    stage: s, count: pub.records.filter((r) => r.stage === s).length,
  }));
  const head = fields.map((f) => `<th scope="col">${escapeHtml(labelFor(f))}</th>`).join('');
  const rows = pub.records.map((record) => {
    const cells = fields.map((f, i) => {
      const v = displayValue(record[f]);
      const inner = f === 'stage' && record[f]
        ? `<span class="pill">${escapeHtml(v)}</span>` : escapeHtml(v);
      return i === 0 ? `<th scope="row">${inner}</th>` : `<td>${inner}</td>`;
    }).join('');
    const search = escapeHtml(Object.values(record).join(' ').toLowerCase());
    return `<tr data-search="${search}">${cells}</tr>`;
  }).join('\n            ');
  const metricCards = pub.metrics.map((m) => `
        <article class="metric"><span>${escapeHtml(m.label)}</span><strong>${escapeHtml(displayValue(m.value))}</strong></article>`).join('');
  const stageChips = stageCounts.map(({ stage, count }) =>
    `<span class="chip">${escapeHtml(stage)} <b>${count}</b></span>`).join('');
  const description = pub.description
    || `${pub.kindLabel || 'A living app'} published read-only with GENESIS — ${pub.records.length} record${pub.records.length === 1 ? '' : 's'}, updated to version ${pub.version}.`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(pub.title)} · GENESIS</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="robots" content="index,follow">
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(pub.title)}">
<meta property="og:description" content="${escapeHtml(description)}">${url ? `
<meta property="og:url" content="${escapeHtml(url)}">
<link rel="canonical" href="${escapeHtml(url)}">` : ''}
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='${encodeURIComponent(pub.accent)}'/%3E%3Ctext x='16' y='22' font-size='17' font-family='sans-serif' font-weight='bold' fill='white' text-anchor='middle'%3EG%3C/text%3E%3C/svg%3E">
<style>
  :root{--accent:${pub.accent};--ink:#221c35;--muted:#6f6a85;--bg:#faf8f2;--card:#fff;--line:#e9e4d8}
  *{box-sizing:border-box} body{margin:0;font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink);line-height:1.55}
  .hero{background:linear-gradient(135deg,var(--accent),#221c35 130%);color:#fff;padding:56px 20px 84px}
  .wrap{max-width:1040px;margin:0 auto;padding:0 20px}
  .brand{display:flex;align-items:center;gap:10px;font-weight:800;letter-spacing:.14em;font-size:13px;text-transform:uppercase;opacity:.92}
  .brand i{width:30px;height:30px;border-radius:9px;background:rgba(255,255,255,.18);display:grid;place-items:center;font-style:normal}
  h1{font-size:clamp(34px,6vw,58px);line-height:1.05;margin:26px 0 12px;letter-spacing:-.02em}
  .lede{max-width:640px;font-size:18px;opacity:.9;margin:0}
  .badges{display:flex;flex-wrap:wrap;gap:8px;margin-top:22px}
  .badge{border:1px solid rgba(255,255,255,.45);border-radius:999px;padding:4px 12px;font-size:13px}
  main{margin-top:-52px;padding-bottom:56px}
  .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px}
  .metric{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:18px;box-shadow:0 12px 32px rgba(34,28,53,.08)}
  .metric span{display:block;color:var(--muted);font-size:13px;text-transform:uppercase;letter-spacing:.08em}
  .metric strong{display:block;font-size:30px;margin-top:4px;letter-spacing:-.02em}
  .panel{background:var(--card);border:1px solid var(--line);border-radius:20px;margin-top:18px;padding:22px;box-shadow:0 12px 32px rgba(34,28,53,.06)}
  .panel-head{display:flex;flex-wrap:wrap;gap:14px;align-items:center;justify-content:space-between}
  h2{margin:0;font-size:22px} .count{color:var(--muted);font-size:14px}
  .chips{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 4px}
  .chip{background:#f3efe4;border-radius:999px;padding:4px 11px;font-size:13px}.chip b{color:var(--accent)}
  input[type=search]{width:min(320px,100%);padding:11px 14px;border:1px solid var(--line);border-radius:12px;font:inherit;background:#fff}
  input[type=search]:focus{outline:3px solid color-mix(in srgb,var(--accent) 35%,transparent);border-color:var(--accent)}
  .table-wrap{overflow-x:auto;margin-top:14px}
  table{border-collapse:collapse;width:100%;min-width:560px}
  th,td{text-align:left;padding:12px 14px;border-bottom:1px solid var(--line);vertical-align:top}
  thead th{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.09em}
  tbody th{font-weight:650} tbody tr:hover{background:#fcfaf4}
  .pill{display:inline-block;background:color-mix(in srgb,var(--accent) 14%,#fff);color:var(--ink);border:1px solid color-mix(in srgb,var(--accent) 35%,#fff);border-radius:999px;padding:2px 10px;font-size:13px;white-space:nowrap}
  .empty{text-align:center;color:var(--muted);padding:38px 16px}
  footer{color:var(--muted);font-size:14px;text-align:center;padding:0 20px 44px}
  footer b{color:var(--ink);letter-spacing:.12em}
  @media(max-width:640px){.hero{padding-top:36px}.panel{padding:16px}th,td{padding:10px}}
  @media(prefers-color-scheme:dark){:root{--ink:#f2effa;--muted:#aaa4c2;--bg:#171321;--card:#211b33;--line:#352c50}.chip{background:#2b2344}input[type=search]{background:#171321;color:var(--ink)}tbody tr:hover{background:#261e3d}}
</style>
</head>
<body>
${preview ? `<div role="note" style="position:sticky;top:0;z-index:200;background:#10231c;color:#f5eeda;text-align:center;padding:12px 16px;font:700 15px system-ui">Preview — publish with Starter to go live. This preview cannot take payments or messages.</div>` : ''}
<header class="hero"><div class="wrap">
  <div class="brand"><i aria-hidden="true">G</i> GENESIS</div>
  <h1>${escapeHtml(pub.title)}</h1>
  <p class="lede">${escapeHtml(description)}</p>
  <div class="badges">${pub.kindLabel ? `<span class="badge">${escapeHtml(pub.kindLabel)}</span>` : ''}<span class="badge">${preview ? 'Preview — read only' : 'Read-only public view'}</span><span class="badge">Version ${pub.version}</span></div>
</div></header>
<main class="wrap">
  ${metricCards ? `<section class="metrics" aria-label="Key numbers">${metricCards}</section>` : ''}
  <section class="panel" aria-label="Records">
    <div class="panel-head">
      <div><h2>Records</h2><span class="count" id="count">${pub.records.length} shown</span></div>
      <input type="search" id="search" placeholder="Search records…" aria-label="Search records">
    </div>
    ${stageChips ? `<div class="chips">${stageChips}</div>` : ''}
    ${pub.records.length ? `<div class="table-wrap"><table>
      <thead><tr>${head}</tr></thead>
      <tbody>
            ${rows}
      </tbody>
    </table></div>
    <p class="empty" id="no-results" hidden>No records match that search.</p>`
    : '<p class="empty">Nothing published here yet — check back soon.</p>'}
  </section>
</main>
<footer>Published read-only with <b>GENESIS</b> · describe it, get living personal software.${url ? `<br><a href="${escapeHtml(url)}">${escapeHtml(url)}</a>` : ''}</footer>
<script>
  var input=document.getElementById('search'),rows=[].slice.call(document.querySelectorAll('tbody tr')),
      count=document.getElementById('count'),empty=document.getElementById('no-results');
  if(input)input.addEventListener('input',function(){
    var q=input.value.trim().toLowerCase(),shown=0;
    rows.forEach(function(r){var hit=!q||r.dataset.search.indexOf(q)>-1;r.hidden=!hit;if(hit)shown++;});
    if(count)count.textContent=shown+' shown'; if(empty)empty.hidden=shown>0;
  });
</script>
</body>
</html>
`;
}

/* ---------------------------------------------------------------- exports */
function exportJson(app) {
  return `${JSON.stringify({
    format: 'genesis-app/v1',
    exportedAt: new Date().toISOString(),
    app: publicApp(app),
  }, null, 2)}\n`;
}

function exportStandaloneHtml(app) {
  return renderPublicHtml(app);
}

/* -------------------------------------------------------------------- ZIP */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date) ? date : new Date();
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}
function zipEntryName(name) {
  const raw = String(name ?? '');
  if (/^[/\\]/.test(raw) || /^[a-z]:/i.test(raw)) throw new Error(`Unsafe ZIP entry name: ${name}`);
  const clean = raw.replace(/\\/g, '/');
  if (!clean || clean.endsWith('/') || clean.split('/').some((p) => !p || p === '.' || p === '..')) {
    throw new Error(`Unsafe ZIP entry name: ${name}`);
  }
  return clean;
}

/**
 * Create a ZIP Buffer from [{ name, content, modified? }] using the store
 * method (no compression) with CRC-32 — readable by every unzip tool,
 * zero dependencies. Content may be a string, Buffer or Uint8Array.
 */
function createZip(files) {
  if (!Array.isArray(files) || !files.length) throw new Error('createZip needs at least one file');
  if (files.length > 0xffff) throw new Error('Too many files for a plain ZIP archive');
  const seen = new Set();
  const localParts = []; const centralParts = []; let offset = 0;

  for (const file of files) {
    const name = zipEntryName(file && file.name);
    if (seen.has(name)) throw new Error(`Duplicate ZIP entry: ${name}`);
    seen.add(name);
    const data = Buffer.isBuffer(file.content) ? file.content
      : file.content instanceof Uint8Array ? Buffer.from(file.content)
        : Buffer.from(String(file.content ?? ''), 'utf8');
    if (data.length > 0xffffffff) throw new Error(`File too large for a plain ZIP archive: ${name}`);
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const { time, date } = dosDateTime(file.modified);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);       // local file header
    local.writeUInt16LE(20, 4);               // version needed
    local.writeUInt16LE(0x0800, 6);           // UTF-8 names
    local.writeUInt16LE(0, 8);                // store method
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);     // compressed = stored size
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);               // extra field length
    localParts.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);     // central directory header
    central.writeUInt16LE(20, 4);             // version made by
    central.writeUInt16LE(20, 6);             // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);        // local header offset
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);           // end of central directory
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

/** Portable export: standalone page + machine-readable data + README. */
function exportZip(app) {
  const pub = publicApp(app);
  const readme = `# ${pub.title}

A read-only snapshot of a GENESIS app (version ${pub.version}), exported ${new Date().toISOString().slice(0, 10)}.

## What's inside

- \`index.html\` — the complete public page. Open it in any browser; it
  needs no server, no internet and no other files. You can host it on any
  static host as-is.
- \`app.json\` — the same public data in machine-readable form
  (\`genesis-app/v1\`): title, fields, stages, metrics and records.
- \`README.md\` — this file.

This is a snapshot, not the living app: editing, reminders, memory and
approval-locked actions stay private in GENESIS. Re-export any time to
refresh the snapshot. Nothing private (prompts, history, pending actions)
is included in this archive.
`;
  return createZip([
    { name: 'index.html', content: exportStandaloneHtml(app) },
    { name: 'app.json', content: exportJson(app) },
    { name: 'README.md', content: readme },
  ]);
}

/* ---------------------------------------------------------------- domains */
const BLOCKED_TLDS = new Set(['local', 'internal', 'intranet', 'test', 'invalid', 'example', 'localhost', 'onion']);

function normalizeDomain(input) {
  let raw = String(input ?? '').trim().toLowerCase();
  raw = raw.replace(/^https?:\/\//, '').split(/[/?#]/)[0];
  raw = raw.replace(/:\d+$/, '').replace(/\.$/, '');
  return domainToASCII(raw);
}

/** Validate a custom domain. Returns { valid, domain, errors, isApex, … }. */
function validateDomain(input) {
  const errors = [];
  const raw = String(input ?? '').trim();
  if (!raw) errors.push('Enter a domain, e.g. app.example.com');
  if (/\s/.test(raw)) errors.push('Domain cannot contain spaces');
  if (raw.includes('@')) errors.push('Enter the domain only, without an email address');
  const domain = normalizeDomain(raw);
  if (raw && !domain) errors.push('Domain contains characters that cannot be used in DNS');
  if (domain) {
    if (domain.length > 253) errors.push('Domain is longer than 253 characters');
    if (/^\d+\.\d+\.\d+\.\d+$/.test(domain)) errors.push('Use a domain name, not an IP address');
    if (domain === 'localhost') errors.push('localhost cannot be a public custom domain');
    const labels = domain.split('.');
    if (labels.length < 2) errors.push('Domain needs a suffix, e.g. example.com');
    for (const label of labels) {
      if (!label) { errors.push('Domain has an empty part (double dot)'); break; }
      if (label.length > 63) errors.push(`"${label.slice(0, 20)}…" is longer than 63 characters`);
      if (!/^[a-z0-9-]+$/.test(label)) errors.push(`"${label}" may only use letters, numbers and hyphens`);
      if (/^-|-$/.test(label)) errors.push(`"${label}" cannot start or end with a hyphen`);
    }
    const tld = labels[labels.length - 1];
    if (labels.length >= 2 && !/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(tld)) {
      errors.push('The domain suffix (e.g. .com) does not look valid');
    }
    if (BLOCKED_TLDS.has(tld)) errors.push(`.${tld} domains are not public and cannot be connected`);
  }
  const labels = domain ? domain.split('.') : [];
  return {
    valid: errors.length === 0,
    domain: errors.length === 0 ? domain : null,
    input: raw,
    errors,
    isApex: labels.length === 2,
    subdomain: labels.length > 2 ? labels.slice(0, -2).join('.') : null,
    registrableDomain: labels.length >= 2 ? labels.slice(-2).join('.') : null,
  };
}

function verifyTokenFor(domain, targetHost) {
  const digest = crypto.createHash('sha256')
    .update(`genesis-verify:${domain}:${String(targetHost || '').toLowerCase()}`)
    .digest('base64url').slice(0, 32);
  return `genesis-verify=${digest}`;
}
function isIpv4(value) {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value || '')
    && value.split('.').every((part) => Number(part) <= 255);
}

/**
 * DNS records to add at the registrar. Subdomains use CNAME; apex domains
 * use A (when the target is an IP) or ALIAS/ANAME (when it is a hostname —
 * a plain A record cannot point at a hostname), plus a www CNAME. A TXT
 * record carries the verification token either way.
 */
function dnsInstructions(domainInput, targetHost) {
  const check = validateDomain(domainInput);
  if (!check.valid) throw new Error(check.errors[0] || 'Invalid domain');
  const target = String(targetHost ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!target) throw new Error('A target host is required for DNS instructions');
  const targetIsIp = isIpv4(target);
  if (!targetIsIp && !validateDomain(target).valid) throw new Error(`Invalid target host: ${targetHost}`);
  const { domain, isApex, subdomain } = check;
  const verifyToken = verifyTokenFor(domain, target);
  const ttl = 3600;
  const records = [];

  if (!isApex) {
    records.push({
      type: 'CNAME', name: subdomain, host: domain, value: target, ttl,
      purpose: `Points ${domain} at GENESIS`,
    });
    if (targetIsIp) {
      records.push({
        type: 'A', name: subdomain, host: domain, value: target, ttl,
        purpose: 'Alternative to the CNAME if your registrar prefers an A record (use one, not both)',
        alternative: true,
      });
    }
  } else if (targetIsIp) {
    records.push({
      type: 'A', name: '@', host: domain, value: target, ttl,
      purpose: `Points ${domain} at GENESIS`,
    });
    records.push({
      type: 'CNAME', name: 'www', host: `www.${domain}`, value: target, ttl,
      purpose: `Points www.${domain} at GENESIS too`,
    });
  } else {
    records.push({
      type: 'ALIAS', name: '@', host: domain, value: target, ttl,
      purpose: `Points ${domain} at GENESIS (called ANAME or flattened CNAME at some registrars; a plain A record cannot point at a hostname)`,
    });
    records.push({
      type: 'CNAME', name: 'www', host: `www.${domain}`, value: target, ttl,
      purpose: `Points www.${domain} at GENESIS too`,
    });
  }
  records.push({
    type: 'TXT', name: '_genesis-verify', host: `_genesis-verify.${domain}`,
    value: verifyToken, ttl,
    purpose: 'Proves you control this domain — GENESIS checks for this exact value',
  });

  return {
    domain,
    targetHost: target,
    isApex,
    verifyToken,
    records,
    notes: [
      'Add these records where you manage DNS for the domain (your registrar or DNS provider).',
      'DNS changes usually appear within minutes but can take up to 24 hours.',
      'Keep the TXT record in place so GENESIS can re-verify ownership.',
    ],
  };
}

/* ------------------------------------------------------------ DNS checking */
function flattenTxt(records) {
  return (records || []).map((r) => (Array.isArray(r) ? r.join('') : String(r)));
}
async function resolveWith(resolver, type, host) {
  try {
    let values;
    if (typeof resolver === 'function') values = await resolver(host, type);
    else if (type === 'CNAME' && resolver.resolveCname) values = await resolver.resolveCname(host);
    else if (type === 'A' && resolver.resolve4) values = await resolver.resolve4(host);
    else if (type === 'TXT' && resolver.resolveTxt) values = flattenTxt(await resolver.resolveTxt(host));
    else if (resolver.resolve) values = await resolver.resolve(host, type);
    else throw new Error('Resolver does not support DNS lookups');
    return { values: (values || []).map((v) => String(v).replace(/\.$/, '')), error: null };
  } catch (err) {
    const code = err && err.code ? String(err.code) : 'ERROR';
    // "No such record" is a normal pending state, not a failure.
    if (['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'ETIMEOUT'].includes(code)) {
      return { values: [], error: code };
    }
    return { values: [], error: code, message: err && err.message ? String(err.message) : undefined };
  }
}

/**
 * Check a custom domain's DNS. Injectable resolver for tests/offline use:
 * a node:dns/promises-like object ({ resolveCname, resolve4, resolveTxt })
 * or an async function (host, type) => string[].
 * Options: { resolver, targetHost, verifyToken }.
 * Status: verified | misconfigured | pending | invalid.
 */
async function checkDomain(domainInput, options = {}) {
  const check = validateDomain(domainInput);
  const checkedAt = new Date().toISOString();
  if (!check.valid) {
    return {
      domain: null, input: check.input, valid: false, status: 'invalid',
      verified: false, errors: check.errors, checks: null, checkedAt,
    };
  }
  const { domain } = check;
  const resolver = options.resolver || dns.promises;
  const targetHost = options.targetHost
    ? String(options.targetHost).trim().toLowerCase().replace(/\.$/, '') : null;
  const expectedToken = options.verifyToken
    || (targetHost ? verifyTokenFor(domain, targetHost) : null);

  const [cname, a, txt] = await Promise.all([
    resolveWith(resolver, 'CNAME', domain),
    resolveWith(resolver, 'A', domain),
    resolveWith(resolver, 'TXT', `_genesis-verify.${domain}`),
  ]);

  const pointsAtTarget = targetHost
    ? (isIpv4(targetHost)
      ? a.values.includes(targetHost)
      : cname.values.some((v) => v.toLowerCase() === targetHost))
    : null;
  const tokenFound = expectedToken ? txt.values.includes(expectedToken) : null;
  const anyRecords = cname.values.length > 0 || a.values.length > 0 || txt.values.length > 0;
  const expectations = [pointsAtTarget, tokenFound].filter((v) => v !== null);

  let status;
  if (expectations.length && expectations.every(Boolean)) status = 'verified';
  else if (!anyRecords) status = 'pending';
  else if (expectations.length) status = 'misconfigured';
  else status = 'pending'; // resolves, but nothing to verify against yet

  return {
    domain,
    valid: true,
    isApex: check.isApex,
    status,
    verified: status === 'verified',
    targetHost,
    checks: {
      cname: { values: cname.values, error: cname.error, ok: pointsAtTarget },
      a: { values: a.values, error: a.error, ok: pointsAtTarget },
      txt: {
        host: `_genesis-verify.${domain}`, values: txt.values,
        error: txt.error, ok: tokenFound, expected: expectedToken,
      },
    },
    errors: [],
    checkedAt,
  };
}

module.exports = {
  slugify,
  ensureSlug,
  publicApp,
  renderPublicHtml,
  exportJson,
  exportStandaloneHtml,
  createZip,
  exportZip,
  validateDomain,
  dnsInstructions,
  checkDomain,
  crc32,
  verifyTokenFor,
};
