'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { generateApp } = require('../src/genesis');
const {
  slugify, ensureSlug, publicApp, renderPublicHtml, exportJson,
  exportStandaloneHtml, createZip, exportZip, validateDomain,
  dnsInstructions, checkDomain, crc32,
} = require('../src/publish');

/** Minimal store-method ZIP reader: proves structure + CRCs independently. */
function unzipStore(buffer) {
  assert.ok(Buffer.isBuffer(buffer));
  const files = new Map();
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const crc = buffer.readUInt32LE(offset + 14);
    const size = buffer.readUInt32LE(offset + 18);
    assert.equal(buffer.readUInt32LE(offset + 22), size, 'store: sizes match');
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('utf8', offset + 30, offset + 30 + nameLen);
    const start = offset + 30 + nameLen + extraLen;
    const data = buffer.subarray(start, start + size);
    assert.equal(method, 0, `${name} uses store method`);
    assert.equal(crc32(data), crc, `${name} CRC-32 matches`);
    files.set(name, data);
    offset = start + size;
  }
  assert.equal(buffer.readUInt32LE(offset), 0x02014b50, 'central directory follows');
  const eocd = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(eocd), 0x06054b50, 'end of central directory');
  assert.equal(buffer.readUInt16LE(eocd + 10), files.size, 'entry count');
  assert.equal(buffer.readUInt32LE(eocd + 16), offset, 'central directory offset');
  return files;
}

function sampleApp() {
  const app = generateApp('A CRM for my freelance clients');
  app.slug = 'client-crm';
  app.pendingActions = [{ id: 'act_1', type: 'draft_message', body: 'SECRET-DRAFT' }];
  app.records[0].apiKey = 'SECRET-KEY';
  app.records[0].ownerEmail = 'owner@example.com';
  return app;
}

test('slugify: accents, punctuation, length, fallback', () => {
  assert.equal(slugify('Café & Bakery — Orders!'), 'cafe-and-bakery-orders');
  assert.equal(slugify("  Marta's  Shop  "), 'martas-shop');
  assert.equal(slugify('Push-ups 30/day'), 'push-ups-30-day');
  assert.equal(slugify('!!!'), 'app');
  assert.equal(slugify(''), 'app');
  assert.ok(slugify('word '.repeat(30)).length <= 48);
  assert.ok(!slugify('word '.repeat(30)).endsWith('-'));
});

test('ensureSlug: unique, reserved-safe, stable, sets app.slug', () => {
  const app = { title: 'Money Mirror' };
  assert.equal(ensureSlug(app, []), 'money-mirror');
  assert.equal(app.slug, 'money-mirror');
  assert.equal(ensureSlug({ title: 'Money Mirror' }, ['money-mirror']), 'money-mirror-2');
  assert.equal(ensureSlug({ title: 'Money Mirror' }, new Set(['money-mirror', 'money-mirror-2'])), 'money-mirror-3');
  assert.equal(ensureSlug({ title: 'Admin' }, []), 'admin-2');
  assert.equal(ensureSlug({ title: 'X' }, [{ slug: 'x' }]), 'x-2');
  const mine = { title: 'Renamed', slug: 'stable-url' };
  assert.equal(ensureSlug(mine, [mine, { slug: 'other' }]), 'stable-url');
  assert.throws(() => ensureSlug(null, []), TypeError);
});

test('publicApp: whitelist only, sensitive fields stripped, deep-frozen', () => {
  const pub = publicApp(sampleApp());
  assert.equal(pub.readOnly, true);
  assert.equal(pub.slug, 'client-crm');
  assert.ok(pub.records.length >= 3);
  const serialised = JSON.stringify(pub);
  for (const leak of ['SECRET-DRAFT', 'SECRET-KEY', 'owner@example.com', 'prompt',
    'pendingActions', 'snapshots', 'history', 'reminders', 'privacy']) {
    assert.ok(!serialised.includes(leak), `publicApp must not contain ${leak}`);
  }
  assert.deepEqual(Object.keys(pub.records[0]).sort(),
    ['company', 'id', 'name', 'nextStep', 'stage', 'value']);
  assert.ok(Object.isFrozen(pub) && Object.isFrozen(pub.records) && Object.isFrozen(pub.records[0]));
  assert.throws(() => { pub.title = 'hacked'; }, TypeError);
  assert.equal(publicApp({ title: 'X', accent: 'red;evil' }).accent, '#7c5cff');
});

test('renderPublicHtml: standalone, escaped, canonical, no private data', () => {
  const app = sampleApp();
  app.title = '<script>alert(1)</script> CRM';
  const html = renderPublicHtml(app, 'https://genesis.example/');
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/genesis\.example\/a\/client-crm">/);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; CRM'));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(!html.includes('SECRET'), 'no private data in public page');
  assert.ok(!/(src|href)="https?:\/\//.test(html.replace(/href="https:\/\/genesis\.example[^"]*"/g, '')),
    'no external assets');
  assert.match(html, /Ada Lovelace Studio/);
  assert.match(html, /Pipeline value/);
  assert.match(html, /Read-only public view/);
  assert.match(html, /@media\(max-width:640px\)/);
  assert.ok(!renderPublicHtml(sampleApp()).includes('canonical'), 'canonical only with baseUrl');
  assert.ok(!renderPublicHtml(sampleApp(), 'javascript:alert(1)').includes('javascript:'));
});

test('exportJson + exportStandaloneHtml', () => {
  const parsed = JSON.parse(exportJson(sampleApp()));
  assert.equal(parsed.format, 'genesis-app/v1');
  assert.equal(parsed.app.slug, 'client-crm');
  assert.ok(!JSON.stringify(parsed).includes('SECRET'));
  const html = exportStandaloneHtml(sampleApp());
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /Client CRM|A CRM for my freelance clients/);
});

test('createZip: store method, CRC-32, round-trip, safety', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926, 'known CRC-32 check value');
  const zip = createZip([
    { name: 'a.txt', content: 'hello' },
    { name: 'dir/b.bin', content: Buffer.from([0, 1, 2, 255]) },
    { name: 'café.txt', content: 'unicode name + content ✓' },
  ]);
  const files = unzipStore(zip);
  assert.equal(files.get('a.txt').toString(), 'hello');
  assert.deepEqual([...files.get('dir/b.bin')], [0, 1, 2, 255]);
  assert.equal(files.get('café.txt').toString(), 'unicode name + content ✓');
  assert.throws(() => createZip([]), /at least one/);
  assert.throws(() => createZip([{ name: '../evil.txt', content: 'x' }]), /Unsafe/);
  assert.throws(() => createZip([{ name: '/abs.txt', content: 'x' }]), /Unsafe/);
  assert.throws(() => createZip([
    { name: 'a.txt', content: '1' }, { name: 'a.txt', content: '2' },
  ]), /Duplicate/);
});

test('exportZip: index.html + app.json + README, all sanitized', () => {
  const files = unzipStore(exportZip(sampleApp()));
  assert.deepEqual([...files.keys()], ['index.html', 'app.json', 'README.md']);
  assert.match(files.get('index.html').toString(), /^<!DOCTYPE html>/);
  assert.equal(JSON.parse(files.get('app.json').toString()).format, 'genesis-app/v1');
  assert.match(files.get('README.md').toString(), /read-only snapshot/i);
  for (const [name, data] of files) assert.ok(!data.toString().includes('SECRET'), `${name} clean`);
});

test('validateDomain: normalises good, rejects bad with reasons', () => {
  assert.deepEqual(
    (({ valid, domain, isApex, subdomain }) => ({ valid, domain, isApex, subdomain }))(
      validateDomain('HTTPS://App.Example.com/path')),
    { valid: true, domain: 'app.example.com', isApex: false, subdomain: 'app' });
  assert.equal(validateDomain('example.com.').isApex, true);
  assert.equal(validateDomain('bücher.de').valid, true, 'IDN via punycode');
  assert.match(validateDomain('bücher.de').domain, /^xn--/);
  for (const bad of ['', 'localhost', 'example', 'exa mple.com', '-bad.com',
    'bad-.com', 'a..com', '192.168.0.1', 'user@example.com', 'site.local', 'x.c']) {
    const result = validateDomain(bad);
    assert.equal(result.valid, false, `${JSON.stringify(bad)} invalid`);
    assert.equal(result.domain, null);
    assert.ok(result.errors.length >= 1);
  }
});

test('dnsInstructions: CNAME subdomain, A/ALIAS apex, TXT verify token', () => {
  const sub = dnsInstructions('app.example.com', 'genesis.example.net');
  const cname = sub.records.find((r) => r.type === 'CNAME');
  assert.deepEqual(
    { name: cname.name, host: cname.host, value: cname.value },
    { name: 'app', host: 'app.example.com', value: 'genesis.example.net' });
  const txt = sub.records.find((r) => r.type === 'TXT');
  assert.equal(txt.host, '_genesis-verify.app.example.com');
  assert.equal(txt.value, sub.verifyToken);
  assert.match(sub.verifyToken, /^genesis-verify=[A-Za-z0-9_-]{32}$/);
  assert.equal(dnsInstructions('app.example.com', 'genesis.example.net').verifyToken,
    sub.verifyToken, 'token is deterministic');

  const apexIp = dnsInstructions('example.com', '203.0.113.10');
  assert.equal(apexIp.records.find((r) => r.type === 'A').name, '@');
  assert.equal(apexIp.records.find((r) => r.type === 'CNAME').host, 'www.example.com');
  assert.ok(apexIp.records.some((r) => r.type === 'TXT'));

  const apexHost = dnsInstructions('example.com', 'genesis.example.net');
  assert.equal(apexHost.records[0].type, 'ALIAS', 'apex cannot A-record to a hostname');
  assert.ok(apexHost.records.some((r) => r.type === 'CNAME'));
  assert.ok(apexHost.records.some((r) => r.type === 'TXT'));

  assert.throws(() => dnsInstructions('not a domain', 'genesis.example.net'));
  assert.throws(() => dnsInstructions('example.com', ''));
});

test('checkDomain: verified / pending / misconfigured / invalid via injected resolver', async () => {
  const instructions = dnsInstructions('app.example.com', 'genesis.example.net');
  const good = {
    resolveCname: async () => ['genesis.example.net.'],
    resolve4: async () => { const e = new Error('no'); e.code = 'ENODATA'; throw e; },
    resolveTxt: async () => [[instructions.verifyToken]],
  };
  const verified = await checkDomain('app.example.com',
    { resolver: good, targetHost: 'genesis.example.net' });
  assert.equal(verified.status, 'verified');
  assert.equal(verified.verified, true);
  assert.equal(verified.checks.txt.ok, true);

  const empty = {
    resolveCname: async () => { const e = new Error('no'); e.code = 'ENOTFOUND'; throw e; },
    resolve4: async () => [],
    resolveTxt: async () => [],
  };
  const pending = await checkDomain('app.example.com',
    { resolver: empty, targetHost: 'genesis.example.net' });
  assert.equal(pending.status, 'pending');
  assert.equal(pending.verified, false);

  const wrong = {
    resolveCname: async () => ['someone-else.example.net'],
    resolve4: async () => ['198.51.100.7'],
    resolveTxt: async () => [['genesis-verify=wrong']],
  };
  const misconfigured = await checkDomain('app.example.com',
    { resolver: wrong, targetHost: 'genesis.example.net' });
  assert.equal(misconfigured.status, 'misconfigured');
  assert.equal(misconfigured.checks.cname.ok, false);

  // Function-style resolver + explicit token, A-record target.
  const apex = dnsInstructions('example.com', '203.0.113.10');
  const fnResolver = async (host, type) => {
    if (type === 'A') return ['203.0.113.10'];
    if (type === 'TXT') return [apex.verifyToken];
    return [];
  };
  const apexResult = await checkDomain('example.com',
    { resolver: fnResolver, targetHost: '203.0.113.10', verifyToken: apex.verifyToken });
  assert.equal(apexResult.status, 'verified');
  assert.equal(apexResult.isApex, true);

  const invalid = await checkDomain('not a domain', { resolver: good });
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.length >= 1);
});
