'use strict';
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let apps=[],active=null;
const EXAMPLES=[
 'A CRM for my freelance clients with deal values and next steps',
 'A planner for my wedding tasks and deadlines',
 'A push-up counter with a daily goal of 30',
 'Track my spending by category'];
$('examples').innerHTML=EXAMPLES.map(e=>`<button class="chip" type="button">${esc(e)}</button>`).join('');
document.querySelectorAll('#examples .chip').forEach((c,i)=>c.onclick=()=>{$('prompt').value=EXAMPLES[i];create();});
const EVOLVE=['Add a field called phone','Make it coral','Make it violet','Deploy it'];
$('evolveChips').innerHTML=EVOLVE.map(e=>`<button class="chip" type="button">${esc(e)}</button>`).join('');
document.querySelectorAll('#evolveChips .chip').forEach((c,i)=>c.onclick=()=>{$('command').value=EVOLVE[i];evolve();});

async function api(path,body){ const r=await fetch(path,{method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  const d=await r.json(); if(!r.ok) throw new Error(d.error||'Something went wrong'); return d; }
function connectorText(c){ return Object.entries(c).map(([k,v])=>`${k}: ${v}`).join(' · '); }

function recLine(app,r){
  if(app.kind==='crm') return `<div class="main"><b>${esc(r.name)}</b><small>${esc(r.company||'')} · next: ${esc(r.nextStep||'—')}</small></div>
    <span class="amt">$${Number(r.value||0).toLocaleString()}</span>
    <button class="stagechip" data-act="advance" data-id="${r.id}" style="background:${app.accent}" title="Advance stage">${esc(r.stage)} →</button>`;
  if(app.kind==='planner') return `<button class="iconbtn" data-act="toggle" data-id="${r.id}">${r.done?'✓':'○'}</button>
    <div class="main"><b style="${r.done?'text-decoration:line-through;opacity:.55':''}">${esc(r.title)}</b><small>${esc(r.when||'')} · ${esc(r.priority||'')}</small></div>`;
  if(app.kind==='counter') return `<div class="main"><b>${esc(r.label)}</b><small>goal ${esc(r.goal)}</small></div>
    <span class="amt">${esc(r.count)}</span><button class="iconbtn" data-act="increment" data-id="${r.id}">＋</button>`;
  return `<div class="main"><b>${esc(r.title)}</b><small>${esc(r.category||'')} · ${esc(r.date||'')}</small></div><span class="amt">$${Number(r.amount||0).toLocaleString()}</span>`;
}
function renderApp(app){
  active=app; $('stage').hidden=false;
  const pct=app.kind==='counter'&&app.records[0]?Math.min(100,100*app.records[0].count/Math.max(1,app.records[0].goal)):null;
  const firstField=app.fields[0];
  $('phone').innerHTML=`
    <div class="app-head"><div><span class="kind" style="color:${app.accent}">✦ ${esc(app.kindLabel)} · generated live</span>
    <h2>${esc(app.title)}</h2><small style="color:#8a81a3">“${esc(app.prompt)}”</small></div>
    <span class="ver">v${app.version}</span></div>
    <div class="metrics">${app.metrics.map(m=>`<div class="metric"><b>${esc(m.value)}</b><span>${esc(m.label)}</span></div>`).join('')}</div>
    ${pct!==null?`<div class="bar"><i style="width:${pct}%;background:${app.accent}"></i></div>`:''}
    <div>${app.records.map(r=>`<div class="rec">${recLine(app,r)}<button class="iconbtn" data-act="remove" data-id="${r.id}" title="Remove">×</button></div>`).join('')||'<p class="empty">No entries yet.</p>'}</div>
    <div class="addrow"><input id="newEntry" placeholder="Add ${esc(firstField)}…">
      <button id="addBtn" style="background:${app.accent}">Add</button></div>
    ${app.deployed?`<div class="slug">🚀 Private deploy concept: <strong>genesis.app/${esc(app.slug)}</strong><br>Sharing locked — only you can open it until you approve.</div>`:''}
    <div class="history">${app.history.slice(-4).map(h=>`v${h.v} · ${esc(h.change)}`).join('<br>')}<br>🔒 ${esc(app.privacy)}</div>`;
  $('phone').querySelectorAll('[data-act]').forEach(b=>b.onclick=()=>act(b.dataset.act,b.dataset.id));
  $('addBtn').onclick=()=>{ const v=$('newEntry').value.trim(); if(!v) return;
    const values={}; values[firstField]=v;
    if(app.kind==='tracker'){values.amount=0;values.category='General';values.date=new Date().toISOString().slice(0,10);}
    if(app.kind==='planner'){values.when=new Date().toISOString().slice(0,10);values.priority='Medium';}
    act('add',null,values); };
  renderLibrary();
}
function renderLibrary(){
  $('libCount').textContent=apps.length?`(${apps.length})`:'';
  $('apps').innerHTML=apps.length?apps.map(a=>`
    <button class="appcard" data-open="${a.id}"><span class="dot" style="background:${a.accent}">✦</span>
    <span><b>${esc(a.title)}</b><small>${esc(a.kindLabel)} · v${a.version} · ${a.records.length} entries${a.deployed?' · 🚀 '+esc(a.slug):''}</small></span></button>`).join('')
    :'<p class="empty">Nothing yet — describe your first app above.</p>';
  document.querySelectorAll('[data-open]').forEach(b=>b.onclick=async()=>{
    const a=apps.find(x=>x.id===b.dataset.open); renderApp(a);
    try{await api('/api/genesis/select',{appId:a.id});}catch(e){}
    $('stage').scrollIntoView({behavior:'smooth'});});
}
async function act(type,recordId,values){
  try{ const d=await api('/api/genesis/act',{appId:active.id,action:{type,recordId,values}});
    apps=d.apps; renderApp(d.app); }catch(e){ $('status').textContent=e.message; }
}
async function create(){
  const prompt=$('prompt').value.trim(); if(!prompt){$('status').textContent='Describe it first — one sentence is enough.';return;}
  $('create').disabled=true; $('status').textContent='✦ Creating your living app…';
  try{ const d=await api('/api/genesis/generate',{prompt}); apps=d.apps; renderApp(d.app);
    $('status').textContent=`Created in seconds · voice: ${d.heard.provider}${d.heard.mock?' (labelled mock)':''} · spec archived: ${d.connectors.saved.provider}`;
    $('stage').scrollIntoView({behavior:'smooth'});
  }catch(e){ $('status').textContent=e.message; } finally{ $('create').disabled=false; }
}
async function evolve(){
  const command=$('command').value.trim(); if(!command||!active) return;
  try{ const d=await api('/api/genesis/evolve',{appId:active.id,command}); apps=d.apps; renderApp(d.app);
    $('changeNote').textContent='✦ '+d.change; $('command').value='';
  }catch(e){ $('changeNote').textContent=e.message; }
}
$('create').onclick=create; $('evolveBtn').onclick=evolve;
$('command').addEventListener('keydown',e=>{if(e.key==='Enter')evolve();});
$('mic').onclick=()=>{
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR){ $('status').textContent='Voice typing is not available in this browser — type it, or use a preset above. (Deepgram connector handles voice on the Sprite.)'; return; }
  const rec=new SR(); rec.lang='en-US'; $('status').textContent='🎙 Listening… describe your app';
  rec.onresult=e=>{ $('prompt').value=e.results[0][0].transcript; create(); };
  rec.onerror=()=>{$('status').textContent='Could not hear that — try again or type it.';};
  rec.start();
};
(async()=>{ try{ const d=await api('/api/state'); apps=d.genesis.apps||[];
    $('connectorPill').textContent=Object.values(d.connectors).every(v=>v==='mock')?'demo · labelled mocks':'connectors live';
    $('connectorDetail').textContent=connectorText(d.connectors);
    const a=apps.find(x=>x.id===d.genesis.activeId)||apps[0];
    if(a) renderApp(a); else renderLibrary();
  }catch(e){ $('status').textContent=e.message; } })();
