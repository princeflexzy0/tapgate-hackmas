'use strict';
const test=require('node:test'); const assert=require('node:assert');
const fs=require('node:fs'); const path=require('node:path');
const pub=f=>fs.readFileSync(path.join(__dirname,'..','public',f),'utf8');
test('workspace has no marketing footer',()=>{
  const s=pub('index.html');
  assert.ok(!s.includes('workspace-foot'));
  assert.ok(!s.includes('© 2026 GENESIS'));
  assert.ok(!pub('styles.css').includes('workspace-foot'));
});
test('workspace nav leads back to landing',()=>{
  const s=pub('index.html');
  assert.ok(s.includes('class="brand" href="/"'));
  assert.ok(s.includes('class="ghost home-link" href="/"'));
  assert.ok(s.includes('<a href="/">← Home</a>'));
  assert.ok(s.includes('href="/#pricing"'));
  assert.ok(s.includes('href="/#faq"'));
});
test('landing keeps footer and signed-in workspace route',()=>{
  const s=pub('landing.html');
  assert.ok(s.includes('lp-mega-footer'));
  assert.ok(s.includes('class="brand" href="/"'));
  const js=pub('site.js');
  assert.ok(js.includes('Open workspace'));
  assert.ok(js.includes("d.user.signedIn"));
});
