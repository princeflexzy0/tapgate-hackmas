'use strict';
const $=id=>document.getElementById(id);
const ic=(n,c='')=>`<svg class="icon ${c}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let apps=[],active=null,memory=null,pricing=[],query='',editingId=null;
let user=JSON.parse(localStorage.getItem('genesisUser')||'null');
const EXAMPLES=[
 'A CRM for my freelance clients — remind me every Friday to chase invoices',
 'Bookings for my salon with prices and confirmed stages',
 'Inventory for my shop with reorder levels',
 'A planner for my wedding tasks and deadlines',
 'A push-up counter with a daily goal of 30',
 'Track my spending by category'];
$('examples').innerHTML=EXAMPLES.map(e=>`<button class="chip" type="button">${esc(e)}</button>`).join('');
document.querySelectorAll('#examples .chip').forEach((c,i)=>c.onclick=()=>{$('prompt').value=EXAMPLES[i];$('prompt').focus();});
const EVOLVE=['Draft a follow-up','Remind me every Friday to review this','Deploy it'];
$('evolveChips').innerHTML=EVOLVE.map(e=>`<button class="chip" type="button">${esc(e)}</button>`).join('');
document.querySelectorAll('#evolveChips .chip').forEach((c,i)=>c.onclick=()=>{$('command').value=EVOLVE[i];evolve();});

async function api(path,body){ const r=await fetch(path,{method:body?'POST':'GET',
  headers:{'content-type':'application/json',...(user?{'x-genesis-user':user.key}:{})},
  body:body?JSON.stringify(body):undefined});
  const d=await r.json(); if(!r.ok) throw new Error(d.error||'Something went wrong'); return d; }
function visibleRecords(app){
  if(!query) return app.records;
  const q=query.toLowerCase();
  return app.records.filter(r=>Object.values(r).join(' ').toLowerCase().includes(q));
}
function recLine(app,r){
  const stageBtn=r.stage!==undefined?`<button class="stagechip" data-act="advance" data-id="${r.id}" style="background:${app.accent}" title="Advance stage">${esc(r.stage)}${ic('arrow','sm')}</button>`:'';
  if(app.kind==='crm') return `<div class="main"><b>${esc(r.name)}</b><small>${esc(r.company||'')} · next: ${esc(r.nextStep||'—')}${r.phone?' · '+esc(r.phone):''}</small></div>
    <span class="amt">$${Number(r.value||0).toLocaleString()}</span>${stageBtn}`;
  if(app.kind==='booking') return `<div class="main"><b>${esc(r.client)}</b><small>${esc(r.service||'')} · ${esc(r.when||'')}</small></div>
    <span class="amt">$${Number(r.price||0).toLocaleString()}</span>${stageBtn}`;
  if(app.kind==='inventory'){ const low=(+r.quantity||0)<=(+r.reorderAt||0);
    return `<div class="main"><b>${esc(r.item)} ${low?'<span class="low">LOW</span>':''}</b><small>${esc(r.location||'')} · reorder at ${esc(r.reorderAt)}</small></div>
    <span class="amt">${esc(r.quantity)}</span>`; }
  if(app.kind==='planner') return `<button class="iconbtn" data-act="toggle" data-id="${r.id}" title="${r.done?'Reopen':'Mark done'}">${ic(r.done?'check-circle':'check')}</button>
    <div class="main"><b style="${r.done?'text-decoration:line-through;opacity:.55':''}">${esc(r.title)}</b><small>${esc(r.when||'')} · ${esc(r.priority||'')}</small></div>`;
  if(app.kind==='counter') return `<div class="main"><b>${esc(r.label)}</b><small>goal ${esc(r.goal)}</small></div>
    <button class="iconbtn" data-act="decrement" data-id="${r.id}" title="Decrease">${ic('minus')}</button><span class="amt">${esc(r.count)}</span><button class="iconbtn" data-act="increment" data-id="${r.id}" title="Increase">${ic('plus')}</button>`;
  const extra=app.fields.filter(f=>!['title','amount','category','date'].includes(f)).map(f=>r[f]?` · ${esc(f)}: ${esc(r[f])}`:'').join('');
  return `<div class="main"><b>${esc(r.title)}</b><small>${esc(r.category||'')} · ${esc(r.date||'')}${extra}</small></div><span class="amt">$${Number(r.amount||0).toLocaleString()}</span>`;
}
function editForm(app,r){
  return `<div class="editform">${app.fields.map(f=>`
    <label>${esc(f)}${f==='stage'
      ?`<select data-field="${esc(f)}">${app.stages.map(s=>`<option ${s===r[f]?'selected':''}>${esc(s)}</option>`).join('')}</select>`
      :f==='done'
      ?`<select data-field="${esc(f)}"><option value="false" ${!r[f]?'selected':''}>Open</option><option value="true" ${r[f]?'selected':''}>Done</option></select>`
      :`<input data-field="${esc(f)}" value="${esc(r[f]??'')}" inputmode="${typeof r[f]==='number'?'decimal':'text'}">`}
    </label>`).join('')}
    <div class="row"><button class="primary small" data-save="${r.id}">Save</button>
    <button class="ghost small" data-cancel="1">Cancel</button></div></div>`;
}
function renderApp(app){
  active=app; $('stage').hidden=false;
  const pct=app.kind==='counter'&&app.records[0]?Math.min(100,100*app.records[0].count/Math.max(1,app.records[0].goal)):null;
  const recs=visibleRecords(app);
  const pending=(app.pendingActions||[]).filter(a=>a.status==='awaiting_approval');
  const decided=(app.pendingActions||[]).filter(a=>a.status!=='awaiting_approval').slice(0,3);
  $('phone').style.setProperty('--app-accent',app.accent);
  $('phone').innerHTML=`
    <div class="app-head"><div><span class="kind" style="color:${app.accent}">${esc(app.kindLabel)}</span>
    <h2>${esc(app.title)}</h2><small class="muted">“${esc(app.prompt)}”</small>
    ${app.remembered?`<div class="remembered">${ic('db','sm')}${esc(app.remembered)}</div>`:''}</div>
    <span class="ver">v${app.version}</span></div>
    <div class="metrics">${app.metrics.map(m=>`<div class="metric"><b>${esc(m.value)}</b><span>${esc(m.label)}</span></div>`).join('')}</div>
    ${pct!==null?`<div class="bar"><i style="width:${pct}%;background:${app.accent}"></i></div>`:''}
    <input id="search" class="search" placeholder="Search ${app.records.length} entries…" value="${esc(query)}">
    <div>${recs.map(r=>`<div class="recwrap"><div class="rec">${recLine(app,r)}
      <button class="iconbtn" data-edit="${r.id}" title="Edit every field">${ic('pen')}</button>
      <button class="iconbtn" data-act="duplicate" data-id="${r.id}" title="Duplicate">${ic('copy')}</button>
      <button class="iconbtn" data-act="remove" data-id="${r.id}" title="Remove">${ic('trash')}</button></div>
      ${editingId===r.id?editForm(app,r):''}</div>`).join('')||`<div class="empty plain">${ic('inbox')}<b>No entries match</b><p>Try a different search, or add a new entry below.</p></div>`}</div>
    <div class="addgrid">${app.fields.filter(f=>f!=='done').map(f=>f==='stage'
      ?`<select id="add-${esc(f)}">${app.stages.map(s=>`<option>${esc(s)}</option>`).join('')}</select>`
      :`<input id="add-${esc(f)}" placeholder="${esc(f)}">`).join('')}
      <button id="addBtn" style="background:${app.accent}">${ic('plus','sm')}Add entry</button></div>
    ${(app.reminders||[]).length?`<div class="reminders"><div class="subhead">${ic('bell')}Reminders</div>${app.reminders.map(rem=>`
      <div class="rem ${rem.active?'':'off'}"><span>${esc(rem.text)} <small>· ${esc(rem.cadence)}</small></span>
      <button class="iconbtn" data-rem="${rem.id}" title="${rem.active?'Pause':'Resume'}">${ic(rem.active?'pause':'play')}</button>
      <button class="iconbtn" data-remdel="${rem.id}" title="Delete">${ic('x')}</button></div>`).join('')}</div>`:''}
    ${pending.length?`<div class="approvals"><div class="subhead">${ic('check-circle')}Waiting for your approval</div>
      ${pending.map(a=>`<div class="approval"><b>${esc(a.title)}</b><p>${esc(a.body)}</p>
        <div class="row"><button class="primary small" data-approve="${a.id}">Approve</button>
        <button class="ghost small" data-reject="${a.id}">Reject</button></div></div>`).join('')}</div>`:''}
    ${decided.length?`<div class="decided">${decided.map(a=>`<span>${ic(a.status==='rejected'?'x':'check')}${a.status==='rejected'?'Rejected':'Approved'}: ${esc(a.title)}</span>`).join('')}</div>`:''}
    ${app.deployed?`<div class="slug">Private deploy: <strong>genesis.app/${esc(app.slug)}</strong><br>Only you can open it until you approve sharing.</div>`:''}
    <div class="history">${app.history.slice(-5).map(h=>`v${h.v} · ${esc(h.change)}`).join('<br>')}<br><span class="lock">${ic('lock')}${esc(app.privacy)}</span></div>`;
  $('phone').querySelectorAll('[data-act]').forEach(b=>b.onclick=()=>act(b.dataset.act,b.dataset.id));
  $('phone').querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>{editingId=editingId===b.dataset.edit?null:b.dataset.edit;renderApp(active);});
  $('phone').querySelectorAll('[data-cancel]').forEach(b=>b.onclick=()=>{editingId=null;renderApp(active);});
  $('phone').querySelectorAll('[data-save]').forEach(b=>b.onclick=()=>{
    const values={}; b.closest('.editform').querySelectorAll('[data-field]').forEach(i=>{
      values[i.dataset.field]=i.dataset.field==='done'?(i.value==='true'):i.value;});
    editingId=null; act('update',b.dataset.save,values);});
  $('phone').querySelectorAll('[data-approve]').forEach(b=>b.onclick=()=>act('approve',null,null,b.dataset.approve));
  $('phone').querySelectorAll('[data-reject]').forEach(b=>b.onclick=()=>act('reject',null,null,b.dataset.reject));
  $('phone').querySelectorAll('[data-rem]').forEach(b=>b.onclick=()=>act('toggleReminder',null,null,null,b.dataset.rem));
  $('phone').querySelectorAll('[data-remdel]').forEach(b=>b.onclick=()=>act('removeReminder',null,null,null,b.dataset.remdel));
  const search=$('search'); search.oninput=()=>{query=search.value;const pos=search.selectionStart;renderApp(active);
    const s=$('search');s.focus();s.setSelectionRange(pos,pos);};
  $('addBtn').onclick=()=>{ const values={};
    app.fields.forEach(f=>{ const el=$('add-'+f); if(el) values[f]=el.value; });
    if(app.kind==='tracker'&&!values.date) values.date=new Date().toISOString().slice(0,10);
    if(app.kind==='planner'&&!values.when) values.when=new Date().toISOString().slice(0,10);
    act('add',null,values); };
  renderEditor(app); renderLibrary(); renderMemory();
}
function renderEditor(app){
  const colours=['coral','violet','green','blue','pink','amber','teal'];
  $('editor').innerHTML=`
    <div class="editor">
      <div class="edrow"><label>App name</label><div class="row wrap">
        <input id="edTitle" value="${esc(app.title)}"><button class="ghost small" id="edRename">Rename</button></div></div>
      <div class="edrow"><label>Theme</label><div class="swatches">${colours.map(c=>
        `<button class="swatch${app.accent==={coral:'#ff7a59',violet:'#7c5cff',green:'#00a878',blue:'#0e7cdb',pink:'#e6499b',amber:'#e8a100',teal:'#0aa2a2'}[c]?' on':''}" data-colour="${c}" title="${c}" style="background:${{coral:'#ff7a59',violet:'#7c5cff',green:'#00a878',blue:'#0e7cdb',pink:'#e6499b',amber:'#e8a100',teal:'#0aa2a2'}[c]}"></button>`).join('')}</div></div>
      <div class="edrow"><label>Fields</label><div class="chips">${app.fields.map(f=>
        `<span class="fieldchip">${esc(f)}<button data-delfield="${esc(f)}" title="Remove field">${ic('x')}</button></span>`).join('')}</div>
        <div class="row wrap"><input id="edField" placeholder="New field, e.g. phone">
        <button class="ghost small" id="edAddField">Add field</button></div></div>
      <div class="edrow"><label>Stages</label><div class="chips">${app.stages.map(s=>
        `<span class="fieldchip">${esc(s)}<button data-delstage="${esc(s)}" title="Remove stage">${ic('x')}</button></span>`).join('')}</div>
        <div class="row wrap"><input id="edStage" placeholder="New stage, e.g. Negotiation">
        <button class="ghost small" id="edAddStage">Add stage</button></div></div>
      <div class="edrow"><label>Reminder</label><div class="row wrap">
        <input id="edReminder" placeholder="e.g. every Friday to chase invoices">
        <button class="ghost small" id="edAddReminder">Set reminder</button></div></div>
    </div>`;
  const cmd=c=>{$('command').value=c;evolve();};
  $('edRename').onclick=()=>cmd('Rename it to '+$('edTitle').value);
  document.querySelectorAll('[data-colour]').forEach(b=>b.onclick=()=>cmd('Make it '+b.dataset.colour));
  $('edAddField').onclick=()=>{if($('edField').value.trim())cmd('Add a field called '+$('edField').value.trim());};
  document.querySelectorAll('[data-delfield]').forEach(b=>b.onclick=()=>cmd('Remove field '+b.dataset.delfield));
  $('edAddStage').onclick=()=>{if($('edStage').value.trim())cmd('Add a stage called '+$('edStage').value.trim());};
  document.querySelectorAll('[data-delstage]').forEach(b=>b.onclick=()=>cmd('Remove stage '+b.dataset.delstage));
  $('edAddReminder').onclick=()=>{if($('edReminder').value.trim())cmd('Remind me '+$('edReminder').value.trim());};
}
function renderMemory(){
  if(!memory||!memory.recordCount){$('memoryCard').hidden=true;$('lowerGrid').classList.add('single');return;}
  $('lowerGrid').classList.remove('single');
  $('memoryCard').hidden=false;
  const group=(label,items)=>items.length?`<div class="memgroup"><b>${label}</b><div class="chips">${items.map(i=>`<span class="fieldchip">${esc(i)}</span>`).join('')}</div></div>`:'';
  $('memoryBody').innerHTML=`<p class="hint">${memory.appCount} living apps · ${memory.recordCount} records remembered</p>`
    +group('People',memory.people)+group('Organisations',memory.organisations)
    +group('Categories',memory.categories)+group('Places',memory.places);
}

function renderDashboard(){
  const records=apps.reduce((n,a)=>n+(a.records||[]).length,0);
  const approvals=apps.flatMap(a=>(a.pendingActions||[]).filter(p=>p.status==='awaiting_approval').map(p=>({...p,appTitle:a.title})));
  const reminders=apps.reduce((n,a)=>n+(a.reminders||[]).filter(r=>r.active).length,0);
  $('kpiApps').textContent=apps.length; $('kpiRecords').textContent=records;
  $('kpiApprovals').textContent=approvals.length; $('kpiReminders').textContent=reminders;
  $('navAppCount').textContent=apps.length; $('navAppCount').hidden=!apps.length;
  $('navApprovalCount').textContent=approvals.length; $('navApprovalCount').hidden=!approvals.length;
  const hour=new Date().getHours();
  const part=hour<12?'Good morning':hour<18?'Good afternoon':'Good evening';
  $('greeting').textContent=user?`${part}, ${user.name.split(' ')[0]}`:part;
  $('workspaceSub').textContent=apps.length
    ? `${apps.length} living app${apps.length===1?'':'s'} · ${records} records · ${approvals.length?approvals.length+' decision'+(approvals.length===1?'':'s')+' waiting':'everything is under control'}`
    : 'Create an app, run it here, and evolve it whenever your needs change.';
  $('activityBody').innerHTML=approvals.length
    ? approvals.map(a=>`<div class="activity-item"><span class="activity-dot"></span><div><b>${esc(a.title)}</b><small>${esc(a.appTitle)} · waiting for your decision</small></div><a class="go" href="#stage">Review${ic('arrow','sm')}</a></div>`).join('')
    : `<div class="empty">${ic('check-circle')}<b>All clear</b><p>Nothing waiting. Drafts and sharing requests will appear here for your decision.</p></div>`;
}
function renderLibrary(){
  $('libCount').textContent=apps.length?`(${apps.length})`:''; renderDashboard();
  $('apps').innerHTML=apps.length?apps.map(a=>`
    <button class="appcard${active&&a.id===active.id?' selected':''}" data-open="${a.id}"><span class="dot" style="background:${a.accent}">${ic('layers')}</span>
    <span><b>${esc(a.title)}</b><small>${esc(a.kindLabel)} · v${a.version} · ${a.records.length} entries${a.deployed?' · '+esc(a.slug):''}${(a.pendingActions||[]).some(p=>p.status==='awaiting_approval')?' · approval waiting':''}</small></span><span class="chev">${ic('chev')}</span></button>`).join('')
    :`<div class="empty">${ic('layers')}<b>No apps yet</b><p>Describe what you need and GENESIS will build your first living app.</p></div>`;
  document.querySelectorAll('[data-open]').forEach(b=>b.onclick=async()=>{
    const a=apps.find(x=>x.id===b.dataset.open); query=''; editingId=null; renderApp(a);
    try{await api('/api/genesis/select',{appId:a.id});}catch(e){}
    $('stage').scrollIntoView({behavior:'smooth'});});
}
async function act(type,recordId,values,actionId,reminderId){
  try{ const d=await api('/api/genesis/act',{appId:active.id,action:{type,recordId,values,actionId,reminderId}});
    apps=d.apps; if(d.memory)memory=d.memory; renderApp(d.app);
    if(type==='approve')$('changeNote').textContent='Approved.';
    if(type==='reject')$('changeNote').textContent='Rejected. The agent will not act on it.';
  }catch(e){ $('changeNote').textContent=e.message; }
}
async function create(){
  const prompt=$('prompt').value.trim(); if(!prompt){$('status').textContent='Describe it first — one sentence is enough.';return;}
  $('create').disabled=true; $('status').textContent='Creating your living app…';
  try{ const d=await api('/api/genesis/generate',{prompt}); apps=d.apps; query=''; editingId=null;
    const st=await api('/api/state'); memory=st.memory;
    renderApp(d.app);
    $('status').textContent='Your app is ready. Use it, edit it, or tell GENESIS what to change.';
    $('stage').scrollIntoView({behavior:'smooth'});
  }catch(e){ $('status').textContent=e.message; } finally{ $('create').disabled=false; }
}
async function evolve(){
  const command=$('command').value.trim(); if(!command||!active) return;
  try{ const d=await api('/api/genesis/evolve',{appId:active.id,command}); apps=d.apps; if(d.memory)memory=d.memory;
    renderApp(d.app); $('changeNote').textContent=d.change; $('command').value='';
  }catch(e){ $('changeNote').textContent=e.message; }
}
$('create').onclick=create; $('evolveBtn').onclick=evolve;
$('undoBtn').onclick=async()=>{ if(!active)return;
  try{ const d=await api('/api/genesis/undo',{appId:active.id}); apps=d.apps; if(d.memory)memory=d.memory;
    renderApp(d.app); $('changeNote').textContent='Undone — back to v'+d.app.version;
  }catch(e){ $('changeNote').textContent=e.message; } };
$('command').addEventListener('keydown',e=>{if(e.key==='Enter')evolve();});
$('mic').onclick=()=>{
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR){ $('status').textContent='Voice typing is not available in this browser — type your request instead.'; return; }
  const rec=new SR(); rec.lang='en-US'; $('mic').classList.add('listening');
  rec.onend=()=>$('mic').classList.remove('listening'); $('status').textContent='Listening… describe your app';
  rec.onresult=e=>{ $('prompt').value=e.results[0][0].transcript; create(); };
  rec.onerror=()=>{$('status').textContent='Could not hear that — try again or type it.';};
  rec.start();
};
function renderAuth(){
  const html=user
    ?`<span class="userchip"><span class="avatar">${esc((user.name||'G')[0].toUpperCase())}</span>${esc(user.name)}<button id="signOut" type="button">Sign out</button></span>`
    :`<button class="signinbtn" data-signin type="button">Sign in</button>`;
  $('authArea').innerHTML=html; $('authAreaMobile').innerHTML=html;
  document.querySelectorAll('[data-signin]').forEach(b=>b.onclick=()=>{$('authModal').hidden=false;$('authEmail').focus();});
  document.querySelectorAll('#signOut').forEach(b=>b.onclick=async()=>{user=null;localStorage.removeItem('genesisUser');
    renderAuth(); await loadState(); $('status').textContent='Signed out. Your private workspace remains protected.';});
}
$('authCancel').onclick=()=>{$('authModal').hidden=true;};
$('authModal').addEventListener('click',e=>{if(e.target.id==='authModal')$('authModal').hidden=true;});
$('authSubmit').onclick=async()=>{
  try{ const d=await api('/api/auth/signin',{name:$('authName').value,email:$('authEmail').value});
    user={key:d.user.key,name:d.user.name,email:d.user.email};
    localStorage.setItem('genesisUser',JSON.stringify(user));
    $('authModal').hidden=true; renderAuth(); applyState(d);
    $('status').textContent=`Welcome back, ${user.name}. Your private workspace is ready.`;
  }catch(e){ $('authNote').textContent=e.message; } };
function applyState(d){
  apps=d.genesis.apps||[]; memory=d.memory; pricing=d.pricing||pricing;
  const a=apps.find(x=>x.id===d.genesis.activeId)||apps[0];
  if(a) renderApp(a); else { $('stage').hidden=true; active=null; renderLibrary(); renderMemory(); }
}
async function loadState(){ applyState(await api('/api/state')); }
const focusCreate=()=>{$('composer').scrollIntoView({behavior:'smooth',block:'center'});setTimeout(()=>$('prompt').focus(),350);};
$('newAppBtn').onclick=focusCreate;
/* Nav active state: click + scrollspy across sidebar and mobile bar */
function setNav(id){document.querySelectorAll('[data-nav]').forEach(a=>a.classList.toggle('active',a.dataset.nav===id));}
document.querySelectorAll('[data-nav]').forEach(a=>a.addEventListener('click',()=>setNav(a.dataset.nav)));
const spy=new IntersectionObserver(es=>{es.forEach(e=>{if(e.isIntersecting&&!e.target.hidden&&window.scrollY>240)setNav(e.target.id);});},
  {rootMargin:'-20% 0px -65% 0px'});
['library','stage','memoryCard','approvalsAnchor'].forEach(id=>{const el=$(id);if(el)spy.observe(el);});
window.addEventListener('scroll',()=>{if(window.scrollY<240)setNav('workspace');},{passive:true});
renderAuth(); renderDashboard();
(async()=>{ try{ await loadState(); }catch(e){ $('status').textContent=e.message; } })();
