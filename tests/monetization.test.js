'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const scale=require('../src/scale');
const lib=plan=>({apps:[],billing:{plan,balance:999,ledger:[],period:'2026-12'}});
test('monetization model: free taste, starter go-live, publish limits',()=>{
 assert.deepEqual(scale.PLANS.map(p=>[p.id,p.priceUsd,p.priceNgn,p.monthlyCredits,p.publishLimit,p.commissionPercent]),
  [['free',0,0,30,0,0],['starter',5,5000,200,1,8],['personal',15,15000,500,3,5],['pro',30,30000,1500,10,4],['team',99,99000,6000,null,3]]);
 const free=scale.planById('free');
 assert.equal(free.appLimit,1);assert.equal(free.publish,false);assert.equal(free.bank,false);
 assert.equal(free.customDomain,false);assert.equal(free.export,false);assert.equal(free.watermark,true);assert.equal(free.creditsOnce,true);
});
test('free credits once only, no monthly refill',()=>{
 const l={};scale.ensureBilling(l);assert.equal(l.billing.balance,30);
 l.billing.balance=5;l.billing.period='2020-01';scale.ensureBilling(l);assert.equal(l.billing.balance,5);
});
test('server gates throw 402 upgrade messages',()=>{
 for(const f of ['publish','bank','export']) assert.throws(()=>scale.requirePlan(lib('free'),f),e=>e.statusCode===402&&/Starter/.test(e.message));
 assert.throws(()=>scale.requirePlan(lib('starter'),'customDomain'),/Personal/);
 assert.throws(()=>scale.requirePlan(lib('personal'),'whatsapp'),/Pro/);
 assert.equal(scale.requirePlan(lib('starter'),'bank').id,'starter');
});
test('publish limit per plan, grandfathered app excluded',()=>{
 const apps=[{id:'a',shared:true},{id:'b',shared:false}];
 assert.throws(()=>scale.requirePublish(lib('starter'),apps,'b'),/publish 1 app/);
 assert.equal(scale.requirePublish(lib('starter'),apps,'a').id,'starter'); // already published stays
 assert.equal(scale.requirePublish(lib('personal'),apps,'b').id,'personal');
});
test('pricing pages sell Starter, free cannot publish',()=>{
 for(const f of ['public/pricing.html','public/landing.html']){
  const t=fs.readFileSync(path.join(__dirname,'..',f),'utf8');
  assert.match(t,/Starter/);assert.match(t,/30 credits once/);assert.doesNotMatch(t,/Free 10%/);
 }
 const server=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8');
 assert.match(server,/requirePublish/);assert.match(server,/requirePlan\(library\(s0,key\),'export'/);
});
