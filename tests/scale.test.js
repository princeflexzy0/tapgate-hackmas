'use strict';
const test=require('node:test');const assert=require('node:assert');
const scale=require('../src/scale');
test('plans include credits and limits',()=>{
  assert.equal(scale.PLANS.length,4);
  assert.equal(scale.planById('free').monthlyCredits,50);
  assert.equal(scale.planById('pro').whatsapp,true);
});
test('charge deducts and gates plan features',()=>{
  const lib={};scale.charge(lib,'generate');
  assert.equal(scale.billingState(lib).balance,40);
  assert.throws(()=>scale.charge(lib,'image'),/higher plan/);
  lib.billing.plan='personal';scale.charge(lib,'image');
  assert.equal(scale.billingState(lib).balance,35);
});
test('insufficient credits blocked',()=>{
  const lib={billing:{plan:'personal',balance:3,ledger:[],period:'2026-12'}};
  assert.throws(()=>scale.charge(lib,'generate'),/Not enough credits/);
});
test('templates cover games projects whatsapp',()=>{
  const cats=new Set(scale.TEMPLATES.map(t=>t.category));
  assert.ok(cats.has('Games')&&cats.has('Projects')&&cats.has('WhatsApp'));
});
test('image and logo generation return svg data',()=>{
  assert.match(scale.generateImage('fashion store').url,/^data:image\/svg\+xml/);
  const logo=scale.generateLogo('Ada Styles');assert.equal(logo.initials,'AS');assert.match(logo.url,/data:image/);
});
test('recreate extracts colors and pages',()=>{
  const out=scale.recreateFromReference({memo:'Landing #ff7a59 with pricing contact privacy',screenshotName:'ref.png'});
  assert.deepEqual(out.detected.colors,['#ff7a59']);assert.ok(out.detected.pages.includes('pricing'));
});
test('whatsapp and agensi honest status',()=>{
  assert.equal(scale.whatsappState().approvalGate,true);
  const a=scale.agensiPackage('https://example.com');
  assert.equal(a.creatorSharePercent,70);assert.equal(a.status,'package_prepared_not_submitted');
});
test('billing rails include flutterwave',()=>{
  assert.ok(scale.billingRails().some(r=>r.id==='flutterwave'));
});
