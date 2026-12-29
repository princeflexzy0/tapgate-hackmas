'use strict';
/**
 * GENESIS — the private software factory.
 * Describe it -> living personal software you can fully edit, evolve by
 * talking, and trust: memory across apps, reminders, version undo, and
 * external actions locked behind owner approval. Deterministic local
 * generator (no LLM key needed); on a Sprite, Deepgram/Pinecone/Box/WorkOS
 * connectors broker credentials. Unconfigured adapters are labelled mock.
 * Nothing sends/publishes/shares without an explicit approval tap, and even
 * then this demo only marks it approved — it never actually sends.
 */
const KINDS = {
  crm:      { label:'Client CRM',  accent:'#7c5cff', fields:['name','company','value','stage','nextStep'], stages:['Lead','Talking','Proposal','Won'] },
  planner:  { label:'Planner',     accent:'#ff7a59', fields:['title','when','priority','done'], stages:['Today','This week','Later','Done'] },
  counter:  { label:'Counter',     accent:'#00a878', fields:['label','count','goal'], stages:['Counting'] },
  tracker:  { label:'Tracker',     accent:'#0e7cdb', fields:['title','amount','category','date'], stages:['Logged'] },
  inventory:{ label:'Inventory',   accent:'#e8a100', fields:['item','quantity','location','reorderAt'], stages:['In stock','Low','Reorder'] },
  booking:  { label:'Bookings',    accent:'#e6499b', fields:['client','service','when','price','stage'], stages:['Requested','Confirmed','Done','Paid'] },
};
const KEYWORDS = [
  ['crm', /\b(client|crm|lead|sales|pipeline|customers?|deals?|freelance|agency)\b/i],
  ['booking', /\b(bookings?|appointments?|salon|barber|clinic sessions?|reservations?)\b/i],
  ['inventory', /\b(inventory|stock|warehouse|shop items?|products? in stock)\b/i],
  ['planner', /\b(plan|planner|schedule|tasks?|todo|wedding|trip|event|study|revision|exam)\b/i],
  ['counter', /\b(count|counter|habit|streak|push[- ]?ups?|water|steps|reps|days sober|meditat)/i],
  ['tracker', /\b(track|tracker|expense|spending|budget|money|books?|movies?|plants?|weight)\b/i],
];
const COLOURS={coral:'#ff7a59',violet:'#7c5cff',green:'#00a878',blue:'#0e7cdb',pink:'#e6499b',amber:'#e8a100',teal:'#0aa2a2',ink:'#221c35'};
function detectKind(prompt=''){ for(const [k,re] of KEYWORDS) if(re.test(prompt)) return k; return 'tracker'; }
function titleFrom(prompt, kind){
  const clean = String(prompt).replace(/^(please\s+)?(make|build|create|i need|i want|give me)\s+(me\s+)?(an?\s+)?/i,'').replace(/[.!]+$/,'').trim();
  const words = clean.split(/\s+/).filter(Boolean).slice(0,6).join(' ');
  const t = words ? words[0].toUpperCase()+words.slice(1) : KINDS[kind].label;
  return t.length>48 ? t.slice(0,48)+'…' : t;
}
let seq = 0;
function uid(p){ return `${p}_${Date.now().toString(36)}${(++seq).toString(36)}${Math.floor(Math.random()*1e4).toString(36)}`; }
const clone = o => JSON.parse(JSON.stringify(o));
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
  if(kind==='inventory') return [
    {id:uid('r'),item:'Rice 25kg',quantity:14,location:'Shelf A',reorderAt:5},
    {id:uid('r'),item:'Cooking oil 5L',quantity:3,location:'Shelf B',reorderAt:6},
    {id:uid('r'),item:'Sugar 1kg',quantity:40,location:'Shelf A',reorderAt:10}];
  if(kind==='booking') return [
    {id:uid('r'),client:'Sofia R.',service:'Haircut + colour',when:now,price:85,stage:'Confirmed'},
    {id:uid('r'),client:'James K.',service:'Beard trim',when:now,price:25,stage:'Requested'},
    {id:uid('r'),client:'Priya M.',service:'Balayage',when:now,price:140,stage:'Done'}];
  return [
    {id:uid('r'),title:'Groceries',amount:42,category:'Food',date:now},
    {id:uid('r'),title:'Metro card',amount:18,category:'Transport',date:now},
    {id:uid('r'),title:'Coffee with Sam',amount:6,category:'Food',date:now}];
}
function metrics(app){
  const r = app.records||[];
  const money = n => '$'+Number(n||0).toLocaleString();
  if(app.kind==='crm') return [
    {label:'Pipeline value',value:money(r.reduce((s,x)=>s+(+x.value||0),0))},
    {label:'Open deals',value:r.filter(x=>x.stage!=='Won').length},
    {label:'Won',value:r.filter(x=>x.stage==='Won').length},
    {label:'Avg deal',value:r.length?money(Math.round(r.reduce((s,x)=>s+(+x.value||0),0)/r.length)):'$0'}];
  if(app.kind==='planner') return [
    {label:'Open',value:r.filter(x=>!x.done).length},
    {label:'Done',value:r.filter(x=>x.done).length},
    {label:'High priority',value:r.filter(x=>x.priority==='High'&&!x.done).length},
    {label:'Completion',value:r.length?Math.round(100*r.filter(x=>x.done).length/r.length)+'%':'0%'}];
  if(app.kind==='counter'){ const t=r[0]||{count:0,goal:1}; return [
    {label:'Today',value:t.count},{label:'Goal',value:t.goal},
    {label:'Progress',value:Math.min(100,Math.round(100*t.count/Math.max(1,t.goal)))+'%'},
    {label:'All-time',value:r.reduce((s,x)=>s+(+x.count||0),0)}];}
  if(app.kind==='inventory') return [
    {label:'Items',value:r.length},
    {label:'Units',value:r.reduce((s,x)=>s+(+x.quantity||0),0)},
    {label:'Low stock',value:r.filter(x=>(+x.quantity||0)<=(+x.reorderAt||0)).length},
    {label:'Locations',value:new Set(r.map(x=>x.location).filter(Boolean)).size}];
  if(app.kind==='booking') return [
    {label:'Bookings',value:r.length},
    {label:'Revenue',value:money(r.reduce((s,x)=>s+(+x.price||0),0))},
    {label:'Confirmed',value:r.filter(x=>x.stage==='Confirmed').length},
    {label:'Paid',value:r.filter(x=>x.stage==='Paid').length}];
  const byCat={}; r.forEach(x=>byCat[x.category||'Other']=(byCat[x.category||'Other']||0)+(+x.amount||0));
  return [{label:'Total',value:money(r.reduce((s,x)=>s+(+x.amount||0),0))},
    {label:'Entries',value:r.length},
    {label:'Top category',value:Object.entries(byCat).sort((a,b)=>b[1]-a[1])[0]?.[0]||'—'},
    {label:'Average',value:r.length?money(Math.round(r.reduce((s,x)=>s+(+x.amount||0),0)/r.length)):'$0'}];
}
/** Cross-app memory: entities GENESIS remembers across every living app. */
function extractMemory(apps){
  const people=new Set(), orgs=new Set(), cats=new Set(), places=new Set();
  for(const a of apps||[]) for(const r of a.records||[]){
    if(r.name) people.add(r.name); if(r.client) people.add(r.client);
    if(r.company) orgs.add(r.company);
    if(r.category) cats.add(r.category);
    if(r.location) places.add(r.location);
  }
  return { people:[...people].slice(0,24), organisations:[...orgs].slice(0,24),
           categories:[...cats].slice(0,24), places:[...places].slice(0,24),
           appCount:(apps||[]).length,
           recordCount:(apps||[]).reduce((s,a)=>s+(a.records||[]).length,0) };
}
function snapshot(app){ const s=clone(app); delete s.snapshots; return s; }
function bump(next, change, prev){
  if(prev) next.snapshots=[...(prev.snapshots||[]), snapshot(prev)].slice(-12);
  next.version+=1;
  next.history.push({v:next.version,change,at:new Date().toISOString()});
  next.metrics=metrics(next);
  return next;
}
function generateApp(prompt, opts={}){
  const text = String(prompt||'').trim();
  if(!text) throw new Error('Describe the software you need first');
  const kind = opts.kind && KINDS[opts.kind] ? opts.kind : detectKind(text);
  const base = KINDS[kind];
  const remembered = opts.memory ? extractMemory(opts.memory) : null;
  const app = {
    id: uid('app'), kind, kindLabel: base.label,
    title: titleFrom(text, kind), prompt: text,
    accent: base.accent, theme:'ivory',
    fields:[...base.fields], stages:[...base.stages],
    records: seedRecords(kind), version:1,
    slug: (titleFrom(text,kind).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,32)||'my-app'),
    deployed:false, shared:false, visibility:'private', customDomain:null,
    reminders:[], pendingActions:[], snapshots:[],
    remembered: remembered && remembered.recordCount
      ? `Knows ${remembered.people.length} people, ${remembered.categories.length} categories from your other apps`
      : null,
    createdAt:new Date().toISOString(),
    history:[{v:1,change:`Created from: “${text}”`,at:new Date().toISOString()}],
    privacy:'Private on your Sprite. Nothing shared, sent or published without your tap.',
  };
  // A reminder mentioned in the prompt becomes a real reminder.
  const rem = text.match(/remind me (?:every\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|day|week|morning)?\s*(?:to\s+)?([^.,]*)/i);
  if(rem) app.reminders.push({id:uid('rem'),text:(rem[2]||'check in').trim()||'check in',
    cadence: rem[1] ? `every ${rem[1].toLowerCase()}` : 'once', active:true});
  app.metrics = metrics(app);
  return app;
}
/** Full edit + evolve. Every change is versioned and undoable. */
function evolveApp(app, command){
  const cmd = String(command||'').trim(); if(!cmd) throw new Error('Say how it should evolve');
  const prev = clone(app); const next = clone(app); next.reminders=next.reminders||[]; next.pendingActions=next.pendingActions||[];
  let change=null;
  const m = re => cmd.match(re);
  let x;
  if((x=m(/rename(?: it)? to (.+)/i))){ next.title=x[1].trim().replace(/[.!]+$/,''); change=`Renamed to “${next.title}”`; }
  else if((x=m(/(?:make it|colour|color|theme)\s+(coral|violet|green|blue|pink|amber|teal|ink)/i))){
    next.accent=COLOURS[x[1].toLowerCase()]; next.theme=x[1].toLowerCase(); change=`Theme → ${x[1].toLowerCase()}`; }
  else if((x=m(/add (?:a )?field (?:called )?([a-z][a-z ]{1,24})/i))){
    const f=x[1].trim().replace(/\s+/g,' ');
    if(!next.fields.includes(f)){ next.fields.push(f); next.records.forEach(r=>{ if(!(f in r)) r[f]=''; }); }
    change=`Added field “${f}” — every record now has it, edit inline`; }
  else if((x=m(/(?:remove|delete) (?:the )?field (?:called )?([a-z][a-z ]{1,24})/i))){
    const f=x[1].trim(); if(next.fields.length<=1) throw new Error('An app needs at least one field');
    next.fields=next.fields.filter(v=>v.toLowerCase()!==f.toLowerCase());
    next.records.forEach(r=>{ for(const k of Object.keys(r)) if(k.toLowerCase()===f.toLowerCase()) delete r[k]; });
    change=`Removed field “${f}”`; }
  else if((x=m(/rename field ([a-z][a-z ]{1,24}?) to ([a-z][a-z ]{1,24})/i))){
    const from=x[1].trim(), to=x[2].trim();
    next.fields=next.fields.map(v=>v.toLowerCase()===from.toLowerCase()?to:v);
    next.records.forEach(r=>{ for(const k of Object.keys(r)) if(k.toLowerCase()===from.toLowerCase()){ r[to]=r[k]; delete r[k]; } });
    change=`Field “${from}” → “${to}”`; }
  else if((x=m(/add (?:a )?stage (?:called )?([a-z][a-z ]{1,24})/i))){
    const s=x[1].trim().replace(/\b\w/g,c=>c.toUpperCase());
    if(!next.stages.includes(s)) next.stages.splice(Math.max(0,next.stages.length-1),0,s);
    change=`Added stage “${s}”`; }
  else if((x=m(/(?:remove|delete) (?:the )?stage (?:called )?([a-z][a-z ]{1,24})/i))){
    const s=x[1].trim(); if(next.stages.length<=1) throw new Error('An app needs at least one stage');
    next.stages=next.stages.filter(v=>v.toLowerCase()!==s.toLowerCase());
    next.records.forEach(r=>{ if(r.stage&&r.stage.toLowerCase()===s.toLowerCase()) r.stage=next.stages[0]; });
    change=`Removed stage “${s}”`; }
  else if((x=m(/remind me (?:every\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|day|week|morning)?\s*(?:to\s+)?(.+)/i))){
    const text=x[2].trim().replace(/[.!]+$/,'');
    next.reminders.push({id:uid('rem'),text,cadence:x[1]?`every ${x[1].toLowerCase()}`:'once',active:true});
    change=`Reminder set: ${text}${x[1]?` (every ${x[1].toLowerCase()})`:''}`; }
  else if((x=m(/goal (?:to |of )?(\d+)/i)) && next.records[0]){ next.records[0].goal=+x[1]; change=`Goal → ${x[1]}`; }
  else if(/\b(draft|write|prepare)\b.*\b(follow[- ]?up|message|email|invoice|reminder)\b/i.test(cmd)
       || /\bfollow[- ]?up\b/i.test(cmd)){
    // Approval-locked external action: drafted, never sent by the agent.
    const target = next.records.find(r=>r.stage&&r.stage!=='Won') || next.records[0];
    const who = target ? (target.name||target.client||target.title||'them') : 'them';
    next.pendingActions.unshift({id:uid('act'),type:'draft_message',status:'awaiting_approval',
      title:`Follow-up to ${who}`,
      body:`Hi ${String(who).split(' ')[0]}, just checking in on next steps. Happy to share a short update whenever suits you. — drafted by GENESIS, not sent`,
      createdAt:new Date().toISOString()});
    change=`Drafted follow-up to ${who} — locked until you approve`; }
  else if(/\b(deploy|publish|share|launch)\b/i.test(cmd)){
    next.slug = next.slug || next.title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,32)||'my-app';
    next.deployed=true;
    next.pendingActions.unshift({id:uid('act'),type:'share',status:'awaiting_approval',
      title:`Publish /a/${next.slug}`,body:'Your public URL stays locked until you approve publishing.',
      createdAt:new Date().toISOString()});
    change=`Publish ready: /a/${next.slug} (locked until you approve)`; }
  else { next.note = cmd; change=`Evolved: ${cmd}`; }
  bump(next, change, prev);
  return { app:next, change };
}
/** Undo to the previous version snapshot. */
function undoApp(app){
  const next=clone(app);
  const prev=(next.snapshots||[]).pop();
  if(!prev) throw new Error('Nothing to undo yet');
  const restored={...prev, snapshots:next.snapshots,
    history:[...prev.history,{v:prev.version,change:`Undid v${next.version} → back to v${prev.version}`,at:new Date().toISOString()}]};
  restored.metrics=metrics(restored);
  return restored;
}
/** Interact: add / update any field / increment / toggle / stage / duplicate / remove. */
function actOnApp(app, action={}){
  const next = clone(app); next.pendingActions=next.pendingActions||[]; next.reminders=next.reminders||[];
  const rec = next.records.find(r=>r.id===action.recordId);
  if(action.type==='add'){
    const r={id:uid('r')};
    next.fields.forEach(f=>{ r[f]=action.values?.[f] ?? (f==='done'?false:['count','quantity'].includes(f)?0:f==='goal'?30:['amount','value','price'].includes(f)?0:''); });
    if(r.stage!==undefined && !r.stage) r.stage=next.stages[0];
    if(!Object.entries(r).some(([k,v])=>k!=='id'&&String(v).trim()&&String(v)!=='0'))
      throw new Error('Give the new entry a name/title first');
    next.records.unshift(r);
  } else if(action.type==='approve' || action.type==='reject'){
    const a=next.pendingActions.find(p=>p.id===action.actionId);
    if(!a) throw new Error('Pending action not found');
    if(a.status!=='awaiting_approval') throw new Error('Already decided');
    a.status = action.type==='approve' ? 'approved_not_sent' : 'rejected';
    a.decidedAt=new Date().toISOString();
    if(a.type==='share'&&action.type==='approve'){ next.shared=true; next.deployed=true; next.visibility='public'; }
    bump(next, `${action.type==='approve'?'Approved':'Rejected'}: ${a.title}`, app);
    return next;
  } else if(action.type==='toggleReminder'){
    const rem=next.reminders.find(r=>r.id===action.reminderId);
    if(!rem) throw new Error('Reminder not found'); rem.active=!rem.active;
  } else if(action.type==='removeReminder'){
    next.reminders=next.reminders.filter(r=>r.id!==action.reminderId);
  } else if(!rec) throw new Error('Record not found');
  else if(action.type==='update'){
    for(const [k,v] of Object.entries(action.values||{})){
      if(k==='id') continue;
      rec[k] = (typeof rec[k]==='number' && v!=='' && !Number.isNaN(+v)) ? +v : v;
    }
  }
  else if(action.type==='increment') rec.count=(+rec.count||0)+1;
  else if(action.type==='decrement') rec.count=Math.max(0,(+rec.count||0)-1);
  else if(action.type==='toggle') rec.done=!rec.done;
  else if(action.type==='advance'){ const i=next.stages.indexOf(rec.stage); rec.stage=next.stages[Math.min(next.stages.length-1,i+1)]; }
  else if(action.type==='setStage'){ if(!next.stages.includes(action.stage)) throw new Error('Unknown stage'); rec.stage=action.stage; }
  else if(action.type==='duplicate'){ const c=clone(rec); c.id=uid('r'); next.records.unshift(c); }
  else if(action.type==='remove') next.records=next.records.filter(r=>r.id!==rec.id);
  else throw new Error(`Unknown action ${action.type}`);
  next.metrics=metrics(next);
  return next;
}
function searchRecords(app, query){
  const q=String(query||'').trim().toLowerCase();
  if(!q) return app.records||[];
  return (app.records||[]).filter(r=>Object.values(r).join(' ').toLowerCase().includes(q));
}
const PRICING=[
  {plan:'Free',price:0,unit:'taste',features:['1 private draft','30 credits once','Watermarked preview','No publishing']},
  {plan:'Starter',price:5,unit:'/month',features:['Publish 1 app','Bank + checkout (8% commission)','200 credits/mo','No watermark, export included']},
  {plan:'Personal',price:15,unit:'/month',features:['Publish 3 apps','Custom domain / DNS','500 credits/mo','5% seller commission']},
  {plan:'Pro',price:30,unit:'/month',features:['Business apps: CRM, bookings, inventory','Automations & reports','Document archive (Box)','Priority agent actions'],highlight:true},
  {plan:'Team',price:99,unit:'/month',features:['Shared apps & roles (WorkOS)','Approvals & audit history','Template marketplace access','Family / small-business workspace']},
];
module.exports={ KINDS, COLOURS, PRICING, detectKind, generateApp, evolveApp, undoApp, actOnApp, metrics, extractMemory, searchRecords };
