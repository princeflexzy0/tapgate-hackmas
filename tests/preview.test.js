const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const site=require('../src/site');const publish=require('../src/publish');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
test('preview render: watermark banner, checkout/forms off, internal links stay in preview',()=>{
  const app={id:'a1',title:'Ada Bakery',slug:'ada-bakery',kind:'store',site:site.generateSite('A website for my bakery in Lagos with prices and order online, phone 0803 123 4567')};
  const html=site.renderSiteHtml(app,'shop','https://example.com',{preview:true,root:'https://example.com/preview/abc123'});
  assert.match(html,/Preview — publish with Starter/);
  assert.match(html,/data-preview="1"/);
  assert.match(html,/Preview only — checkout off/);
  assert.match(html,/\/preview\/abc123\/home/);
  assert.match(html,/data-checkout disabled/);
  const live=site.renderSiteHtml(app,'shop','https://example.com');
  assert.doesNotMatch(live,/Preview — publish with Starter/);
});
test('preview public html banner',()=>{
  const html=publish.renderPublicHtml({title:'Tracker',slug:'tracker',records:[],fields:[],stages:[],metrics:[],version:1},'https://example.com',{preview:true});
  assert.match(html,/Preview — publish with Starter/);
});
test('server preview token hashed, expiry, revoke, checkout refusal',()=>{
  const s=read('server.js');
  assert.match(s,/\/api\/genesis\/preview/);
  assert.match(s,/tokenHash:hashToken\(token\)/);
  assert.match(s,/7\*24\*60\*60\*1000/);
  assert.match(s,/revokedAt/);
  assert.match(s,/body\.preview\|\|!hit/);
  assert.match(s,/previewActive/);
  const idx=read('public/index.html');
  assert.match(idx,/Preview — free, read-only/);
  assert.match(idx,/Preview my site/);
  assert.match(idx,/Publish<\/b> makes it a real live site/);
});
