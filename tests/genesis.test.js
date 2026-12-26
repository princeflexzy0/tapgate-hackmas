'use strict';
const test=require('node:test'); const assert=require('node:assert');
const {detectKind,generateApp,evolveApp,actOnApp}=require('../src/genesis');
test('detects kinds from plain English',()=>{
  assert.equal(detectKind('CRM for my freelance clients'),'crm');
  assert.equal(detectKind('planner for wedding tasks'),'planner');
  assert.equal(detectKind('push-up counter daily goal'),'counter');
  assert.equal(detectKind('track my spending'),'tracker');
});
test('generates living app with fields, seed data, metrics',()=>{
  const a=generateApp('A CRM for my freelance clients');
  assert.equal(a.kind,'crm'); assert.ok(a.records.length>=3);
  assert.ok(a.fields.includes('stage')); assert.equal(a.metrics.length,3);
  assert.equal(a.shared,false);
});
test('evolve: rename, colour, field, deploy stays locked',()=>{
  let a=generateApp('Track my spending by category');
  a=evolveApp(a,'Rename it to Money Mirror').app; assert.equal(a.title,'Money Mirror');
  a=evolveApp(a,'Make it coral').app; assert.equal(a.accent,'#ff7a59');
  a=evolveApp(a,'Add a field called note').app; assert.ok(a.fields.includes('note'));
  const d=evolveApp(a,'Deploy it'); assert.ok(d.app.slug); assert.equal(d.app.shared,false);
  assert.ok(d.app.version>=5); assert.ok(d.app.history.length>=5);
});
test('actions: add, increment, toggle, advance, remove',()=>{
  let c=generateApp('push-up counter'); const before=c.records[0].count;
  c=actOnApp(c,{type:'increment',recordId:c.records[0].id});
  assert.equal(c.records[0].count,before+1);
  let p=generateApp('wedding planner tasks');
  p=actOnApp(p,{type:'toggle',recordId:p.records[0].id}); assert.equal(p.records[0].done,true);
  let crm=generateApp('client CRM pipeline');
  const stage=crm.records[2].stage;
  crm=actOnApp(crm,{type:'advance',recordId:crm.records[2].id});
  assert.notEqual(crm.records[2].stage,stage);
  crm=actOnApp(crm,{type:'add',values:{name:'New Client',value:100}});
  assert.equal(crm.records[0].name,'New Client');
  const n=crm.records.length;
  crm=actOnApp(crm,{type:'remove',recordId:crm.records[0].id});
  assert.equal(crm.records.length,n-1);
});
test('empty prompt rejected',()=>assert.throws(()=>generateApp('  ')));
