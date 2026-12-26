'use strict';
/**
 * GENESIS — describe it, get living personal software.
 * Deterministic local generator (no LLM key needed for the demo): parses a
 * plain-English need into a real micro-app spec — kind, fields, actions,
 * seed records, metrics — that the UI renders and the user actually uses.
 * On a Sprite, Deepgram/Pinecone/Box/WorkOS connectors broker credentials;
 * locally every adapter is labelled mock. Nothing here sends or publishes
 * anything: "deploy" creates a private slug concept, sharing needs approval.
 */
const KINDS = {
  crm:     { label:'Client CRM',        accent:'#7c5cff', fields:['name','company','value','stage','nextStep'], stages:['Lead','Talking','Proposal','Won'] },
  planner: { label:'Planner',           accent:'#ff7a59', fields:['title','when','priority','done'], stages:['Today','This week','Later','Done'] },
  counter: { label:'Counter',           accent:'#00a878', fields:['label','count','goal'], stages:['Counting'] },
  tracker: { label:'Tracker',           accent:'#0e7cdb', fields:['title','amount','category','date'], stages:['Logged'] },
};
const KEYWORDS = [
  ['crm', /\b(client|crm|lead|sales|pipeline|customers?|deals?|freelance)\b/i],
  ['planner', /\b(plan|planner|schedule|tasks?|todo|wedding|trip|event|study|revision|exam)\b/i],
  ['counter', /\b(count|counter|habit|streak|push[- ]?ups?|water|steps|reps|days sober|meditat)/i],
  ['tracker', /\b(track|tracker|expense|spending|budget|money|inventory|stock|books?|movies?|plants?|weight)\b/i],
];
function detectKind(prompt=''){ for(const [k,re] of KEYWORDS) if(re.test(prompt)) return k; return 'tracker'; }
function titleFrom(prompt, kind){
  const clean = String(prompt).replace(/^(please\s+)?(make|build|create|i need|i want|give me)\s+(me\s+)?(an?\s+)?/i,'').replace(/[.!]+$/,'').trim();
  const words = clean.split(/\s+/).filter(Boolean).slice(0,6).join(' ');
  const t = words ? words[0].toUpperCase()+words.slice(1) : KINDS[kind].label;
  return t.length>48 ? t.slice(0,48)+'…' : t;
}
let seq = 0;
function uid(p){ return `${p}_${Date.now().toString(36)}${(++seq).toString(36)}`; }
function seedRecords(kind){
  const now = new Date().toISOString().slice(0,10);
  if(kind==='crm') return [
    {id:uid('r'),name:'Ada Lovelace Studio',company:'Studio',value:2400,stage:'Proposal',nextStep:'Send scope Friday'},
    {id:uid('r'),name:'Northwind Labs',company:'SaaS',value:5200,stage:'Talking',nextStep:'Discovery call'},
    {id:uid('r'),name:'Marta — bakery chain',company:'Retail',value:900,stage:'Lead',nextStep:'Intro message'}];
  if(kind==='planner') return [
    {id:uid('r'),title:'Book the venue',when:now,priority:'High',done:false},
    {id:uid('r'),title:'Send invitations',when:now,priority:'Medium',done:false},
    {id:uid('r'),title:'Order flowers',when:now,priority:'Low',done:true}];
  if(kind==='counter') return [
    {id:uid('r'),label:'Today',count:12,goal:30},
    {id:uid('r'),label:'This week',count:64,goal:150}];
  return [
    {id:uid('r'),title:'Groceries',amount:42,category:'Food',date:now},
    {id:uid('r'),title:'Metro card',amount:18,category:'Transport',date:now},
    {id:uid('r'),title:'Coffee with Sam',amount:6,category:'Food',date:now}];
}
function metrics(app){
  const r = app.records||[];
  if(app.kind==='crm') return [
    {label:'Pipeline value',value:'$'+r.reduce((s,x)=>s+(+x.value||0),0).toLocaleString()},
    {label:'Open deals',value:r.filter(x=>x.stage!=='Won').length},
    {label:'Won',value:r.filter(x=>x.stage==='Won').length}];
  if(app.kind==='planner') return [
    {label:'Open',value:r.filter(x=>!x.done).length},
    {label:'Done',value:r.filter(x=>x.done).length},
    {label:'High priority',value:r.filter(x=>x.priority==='High'&&!x.done).length}];
  if(app.kind==='counter'){ const t=r[0]||{count:0,goal:1}; return [
    {label:'Today',value:t.count},{label:'Goal',value:t.goal},
    {label:'Progress',value:Math.min(100,Math.round(100*t.count/Math.max(1,t.goal)))+'%'}];}
  const byCat={}; r.forEach(x=>byCat[x.category||'Other']=(byCat[x.category||'Other']||0)+(+x.amount||0));
  return [{label:'Total',value:'$'+r.reduce((s,x)=>s+(+x.amount||0),0).toLocaleString()},
    {label:'Entries',value:r.length},
    {label:'Top category',value:Object.entries(byCat).sort((a,b)=>b[1]-a[1])[0]?.[0]||'—'}];
}
function generateApp(prompt, opts={}){
  const text = String(prompt||'').trim();
  if(!text) throw new Error('Describe the software you need first');
  const kind = opts.kind && KINDS[opts.kind] ? opts.kind : detectKind(text);
  const base = KINDS[kind];
  const app = {
    id: uid('app'), kind, kindLabel: base.label,
    title: titleFrom(text, kind), prompt: text,
    accent: base.accent, fields:[...base.fields], stages:[...base.stages],
    records: seedRecords(kind), version:1,
    slug: null, deployed:false, shared:false,
    createdAt:new Date().toISOString(),
    history:[{v:1,change:`Created from: “${text}”`,at:new Date().toISOString()}],
    privacy:'Private on your Sprite. Nothing shared, sent or published without your tap.',
  };
  app.metrics = metrics(app);
  return app;
}
/** Evolve by command: rename / colour / add field / goal / deploy concept. */
function evolveApp(app, command){
  const cmd = String(command||'').trim(); if(!cmd) throw new Error('Say how it should evolve');
  const next = JSON.parse(JSON.stringify(app)); let change=null;
  const rename = cmd.match(/rename(?: it)? to (.+)/i);
  const colour = cmd.match(/(?:make it|colour|color)\s+(coral|violet|green|blue|pink|amber|teal)/i);
  const field  = cmd.match(/add (?:a )?field (?:called )?([a-z][a-z ]{1,24})/i);
  const goal   = cmd.match(/goal (?:to |of )?(\d+)/i);
  const COLOURS={coral:'#ff7a59',violet:'#7c5cff',green:'#00a878',blue:'#0e7cdb',pink:'#e6499b',amber:'#e8a100',teal:'#0aa2a2'};
  if(rename){ next.title=rename[1].trim().replace(/[.!]+$/,''); change=`Renamed to “${next.title}”`; }
  else if(colour){ next.accent=COLOURS[colour[1].toLowerCase()]; change=`Accent → ${colour[1].toLowerCase()}`; }
  else if(field){ const f=field[1].trim().replace(/\s+/g,' '); if(!next.fields.includes(f)) next.fields.push(f);
    next.records.forEach(r=>{ if(!(f in r)) r[f]=''; }); change=`Added field “${f}”`; }
  else if(goal && next.records[0]){ next.records[0].goal=+goal[1]; change=`Goal → ${goal[1]}`; }
  else if(/\b(deploy|publish|share|launch)\b/i.test(cmd)){
    // Concept only: private slug, sharing stays locked until human approval.
    next.slug = next.title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,32)||'my-app';
    next.deployed=true; next.shared=false;
    change=`Private deploy concept ready: genesis.app/${next.slug} (sharing locked)`;
  } else {
    // Generic evolution: record the intent as a new view note + version bump.
    next.note = cmd; change=`Evolved: ${cmd}`;
  }
  next.version+=1; next.history.push({v:next.version,change,at:new Date().toISOString()});
  next.metrics=metrics(next);
  return { app:next, change };
}
/** Interact with records: add / increment / toggle / advance stage / remove. */
function actOnApp(app, action={}){
  const next = JSON.parse(JSON.stringify(app));
  const rec = next.records.find(r=>r.id===action.recordId);
  if(action.type==='add'){
    const r={id:uid('r')};
    next.fields.forEach(f=>{ r[f]=action.values?.[f] ?? (f==='done'?false:f==='count'?0:f==='goal'?30:f==='amount'||f==='value'?0:''); });
    if(next.kind==='crm'&&!r.stage) r.stage=next.stages[0];
    if(!Object.values(r).some(v=>String(v).trim())) throw new Error('Give the new entry a name/title first');
    next.records.unshift(r);
  } else if(!rec) throw new Error('Record not found');
  else if(action.type==='increment') rec.count=(+rec.count||0)+1;
  else if(action.type==='toggle') rec.done=!rec.done;
  else if(action.type==='advance'){ const i=next.stages.indexOf(rec.stage); rec.stage=next.stages[Math.min(next.stages.length-1,i+1)]; }
  else if(action.type==='remove') next.records=next.records.filter(r=>r.id!==rec.id);
  else throw new Error(`Unknown action ${action.type}`);
  next.metrics=metrics(next);
  return next;
}
module.exports={ KINDS, detectKind, generateApp, evolveApp, actOnApp, metrics };
