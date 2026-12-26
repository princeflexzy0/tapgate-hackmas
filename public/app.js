'use strict';
const $=id=>document.getElementById(id);
const ic=(n,c='')=>`<svg class="icon ${c}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let apps=[],active=null,memory=null,pricing=[],query='',editingId=null;
let user=JSON.parse(localStorage.getItem('genesisUser')||'null');
const EXAMPLES=[
 'An ecommerce website for my fashion store with shop, product pages, pricing, login, privacy, contact and my phone number',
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
    ${isPublic(app)?`<div class="slug">Public at <strong>${esc(publicUrlFor(app).replace(/^https?:\/\//,''))}</strong><br>Anyone with the link can open it. Unpublish any time below.</div>`
      :app.deployed?`<div class="slug">Ready to publish at <strong>${esc(location.host||'genesis.app')}/a/${esc(app.slug)}</strong><br>Locked — only you can open it until you publish.</div>`:''}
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
  renderEditor(app); renderPublish(app); if(typeof renderSiteEditor==='function')renderSiteEditor(app); renderLibrary(); renderMemory();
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
/* ---------- Publish / custom domain / export ---------- */
let publishBusy=false;
function isPublic(app){return !!(app&&(app.shared||app.visibility==='public'));}
function publicUrlFor(app){
  if(!app) return '';
  if(app.publicUrl) return /^https?:\/\//i.test(app.publicUrl)?app.publicUrl
    :location.origin+(app.publicUrl.startsWith('/')?'':'/')+app.publicUrl;
  return app.slug?location.origin+'/a/'+app.slug:'';
}
function domainOf(app){
  const d=app&&app.customDomain;
  if(!d) return null;
  return typeof d==='string'?{domain:d,status:'pending'}:d;
}
function setPublishNote(msg,isError){
  const el=$('publishNote'); if(!el) return;
  el.textContent=msg||''; el.classList.toggle('is-error',!!isError);
}
async function copyText(text){
  try{ await navigator.clipboard.writeText(text); return true; }
  catch(e){
    const ta=document.createElement('textarea'); ta.value=text;
    ta.style.position='fixed'; ta.style.opacity='0'; document.body.appendChild(ta);
    ta.select(); let ok=false;
    try{ ok=document.execCommand('copy'); }catch(_){ ok=false; }
    ta.remove(); return ok;
  }
}
function dnsRecords(cd){
  const r=cd&&cd.records; if(!r) return [];
  const norm=(type,x)=>typeof x==='string'
    ?{type:type||'TXT',name:'@',value:x}
    :{type:x.type||type||'TXT',name:x.name||x.host||x.hostname||'@',
      value:x.value||x.target||x.content||x.data||'',ttl:x.ttl};
  if(Array.isArray(r)) return r.map(x=>norm(null,x)).filter(x=>x.value);
  return Object.entries(r).flatMap(([k,v])=>Array.isArray(v)?v.map(x=>norm(k,x)):[norm(k,v)])
    .filter(x=>x.value);
}
function domainState(cd){
  const s=String((cd&&cd.status)||'pending').toLowerCase();
  if(['verified','active','connected','live','ok'].includes(s))
    return {cls:'is-ok',label:'Verified',verified:true};
  if(['failed','error','invalid','rejected'].includes(s))
    return {cls:'is-error',label:'Needs attention',verified:false};
  return {cls:'is-pending',label:'Pending DNS',verified:false};
}
function renderPublish(app){
  if(!$('publishPanel')||!app) return;
  const pub=isPublic(app), url=publicUrlFor(app), cd=domainOf(app);
  const status=$('publishStatus');
  status.className='publish-status'+(pub?' is-public':'');
  status.innerHTML=`<i></i>${pub?'Public':'Private'}`;
  const urlInput=$('publishUrl');
  urlInput.value=pub?url:'';
  urlInput.placeholder=app.slug?`${location.host||'genesis.app'}/a/${app.slug} — publish to activate`:'Publish to create your link';
  $('copyPublishUrl').disabled=!pub||!url;
  const open=$('openPublishUrl'); open.hidden=!pub||!url; if(url) open.href=url;
  $('publishHint').textContent=pub
    ?'Anyone with this link can open your app. Your editor and records stay private here.'
    :'Only you can open this app right now. Publishing makes the link above live.';
  const toggle=$('publishToggle');
  toggle.disabled=publishBusy;
  toggle.className=(pub?'ghost':'primary')+' publish-toggle';
  toggle.innerHTML=pub?`${ic('lock','sm')}<span>Unpublish app</span>`
    :`${ic('upload','sm')}<span>Publish app</span>`;
  const input=$('domainInput');
  if(document.activeElement!==input) input.value=(cd&&cd.domain)||'';
  const dStatus=$('domainStatus'), records=dnsRecords(cd), state=domainState(cd);
  dStatus.hidden=!cd;
  if(cd){ dStatus.className='domain-status '+state.cls; dStatus.textContent=state.label; }
  $('domainHint').textContent=!cd
    ?'Use a domain or subdomain you own. We\u2019ll give you the exact DNS records to add at your registrar.'
    :state.verified
      ?`${cd.domain} is verified and pointing at this app.`
      :'Add these records at your registrar, then verify. DNS can take a few minutes to a few hours to spread.';
  $('domainDns').innerHTML=records.length
    ?`<div class="dns-list" role="table" aria-label="DNS records to add">
        <div class="dns-head" role="row"><span>Type</span><span>Name</span><span>Value</span><span></span></div>
        ${records.map(r=>`<div class="dns-record" role="row">
          <span class="dns-type">${esc(r.type)}</span>
          <code title="${esc(r.name)}">${esc(r.name)}</code>
          <code title="${esc(r.value)}">${esc(r.value)}${r.ttl?` <small>TTL ${esc(r.ttl)}</small>`:''}</code>
          <button class="iconbtn" type="button" data-copy="${esc(r.value)}" title="Copy value" aria-label="Copy ${esc(r.type)} record value">${ic('copy')}</button>
        </div>`).join('')}
      </div>`
    :(cd&&!state.verified
      ?'<p class="hint dns-empty">DNS records will appear here once the domain is connected.</p>':'');
  const verify=$('domainVerify');
  verify.hidden=!cd; verify.disabled=publishBusy;
  verify.innerHTML=`${ic('check-circle','sm')}${state.verified?'Re-check DNS':'Verify DNS'}`;
  $('domainConnect').disabled=publishBusy;
  $('domainConnect').textContent=cd?'Reconnect':'Connect';
  document.querySelectorAll('[data-export]').forEach(b=>{b.disabled=publishBusy;});
}
function mergePublishResponse(d){
  if(!d||typeof d!=='object') return active;
  if(Array.isArray(d.apps)) apps=d.apps;
  if(d.memory) memory=d.memory;
  let app=d.app||null;
  if(!app&&active){
    app={...active};
    ['slug','shared','publicUrl','visibility','deployed'].forEach(k=>{
      if(d[k]!==undefined) app[k]=d[k];});
    if(d.customDomain!==undefined) app.customDomain=d.customDomain;
    else if(d.domain||d.status||d.records)
      app.customDomain={...(domainOf(active)||{}),
        ...(d.domain?{domain:d.domain}:{}),
        ...(d.status?{status:d.status}:{}),
        ...(d.records?{records:d.records}:{})};
  }
  if(app){
    const i=apps.findIndex(a=>a.id===app.id);
    if(i>=0) apps[i]=app; else apps.push(app);
    renderApp(app);
  }
  return app||active;
}
async function publishAction(busyMsg,fn,doneMsg){
  if(!active||publishBusy) return;
  publishBusy=true; renderPublish(active); setPublishNote(busyMsg);
  try{ const app=mergePublishResponse(await fn());
    setPublishNote(typeof doneMsg==='function'?doneMsg(app):doneMsg);
  }catch(e){ setPublishNote(e.message||'Something went wrong. Try again.',true); }
  finally{ publishBusy=false; if(active) renderPublish(active); }
}
$('publishToggle').onclick=()=>{
  const next=!isPublic(active);
  publishAction(next?'Publishing your app\u2026':'Unpublishing your app\u2026',
    ()=>api('/api/genesis/publish',{appId:active.id,publish:next}),
    app=>isPublic(app)
      ?`Published. Your app is live at ${publicUrlFor(app)}`
      :'Unpublished. The public link is locked again — only you can open this app.');
};
$('copyPublishUrl').onclick=async()=>{
  const url=$('publishUrl').value; if(!url) return;
  const ok=await copyText(url);
  setPublishNote(ok?'Public link copied.':url,!ok);
  if(ok){ const b=$('copyPublishUrl'); const old=b.innerHTML;
    b.innerHTML=`${ic('check','sm')}Copied`; setTimeout(()=>{b.innerHTML=old;},1600); }
};
function normaliseDomain(raw){
  return String(raw||'').trim().toLowerCase()
    .replace(/^https?:\/\//,'').split(/[/?#]/)[0].replace(/\.$/,'');
}
$('domainConnect').onclick=()=>{
  const domain=normaliseDomain($('domainInput').value);
  $('domainInput').value=domain;
  if(!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)){
    setPublishNote('Enter a valid domain, like app.yourbusiness.com.',true);
    $('domainInput').focus(); return;
  }
  publishAction(`Connecting ${domain}\u2026`,
    ()=>api('/api/genesis/domain',{appId:active.id,domain}),
    app=>{ const cd=domainOf(app);
      return cd&&domainState(cd).verified
        ?`${domain} is connected and verified.`
        :`${domain} connected. Add the DNS records above at your registrar, then tap Verify DNS.`; });
};
$('domainInput').addEventListener('keydown',e=>{
  if(e.key==='Enter'){ e.preventDefault(); $('domainConnect').click(); }});
$('domainVerify').onclick=()=>{
  publishAction('Checking your DNS records\u2026',
    ()=>api('/api/genesis/domain/verify',{appId:active.id}),
    app=>{ const cd=domainOf(app), state=domainState(cd);
      return state.verified
        ?`Verified. ${cd.domain} now points at this app.`
        :'Not verified yet. Check the records match exactly, give DNS time to spread, then verify again.'; });
};
$('domainDns').addEventListener('click',async e=>{
  const b=e.target.closest('[data-copy]'); if(!b) return;
  const ok=await copyText(b.dataset.copy);
  setPublishNote(ok?'DNS record value copied.':'Copy failed — select the value and copy it manually.',!ok);
});
async function downloadExport(format,btn){
  if(!active||publishBusy) return;
  publishBusy=true; renderPublish(active);
  const label=btn.textContent; btn.textContent='Preparing\u2026';
  setPublishNote(`Preparing your ${format.toUpperCase()} export\u2026`);
  try{
    const r=await fetch(`/api/genesis/export?appId=${encodeURIComponent(active.id)}&format=${encodeURIComponent(format)}`,
      {headers:user?{'x-genesis-user':user.key}:{}});
    if(!r.ok){
      let msg='Export failed. Try again.';
      try{ const d=await r.json(); msg=d.error||msg; }
      catch(_){ try{ msg=(await r.text())||msg; }catch(__){} }
      throw new Error(msg);
    }
    const blob=await r.blob();
    const disp=r.headers.get('content-disposition')||'';
    const m=disp.match(/filename\*=(?:UTF-8'')?([^;]+)/i)||disp.match(/filename="?([^";]+)"?/i);
    const name=m?decodeURIComponent(m[1].trim().replace(/^"|"$/g,''))
      :`${active.slug||'genesis-app'}.${format}`;
    const href=URL.createObjectURL(blob);
    const a=document.createElement('a'); a.href=href; a.download=name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(href),4000);
    setPublishNote(`Export downloaded: ${name}`);
  }catch(e){ setPublishNote(e.message||'Export failed. Try again.',true); }
  finally{ publishBusy=false; btn.textContent=label; if(active) renderPublish(active); }
}
document.querySelectorAll('[data-export]').forEach(b=>
  b.onclick=()=>downloadExport(b.dataset.export,b));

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
    <span><b>${esc(a.title)}</b><small>${esc(a.kindLabel)} · v${a.version} · ${a.records.length} entries${isPublic(a)?' · Public':a.deployed?' · '+esc(a.slug):''}${(a.pendingActions||[]).some(p=>p.status==='awaiting_approval')?' · approval waiting':''}</small></span><span class="chev">${ic('chev')}</span></button>`).join('')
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
let recog=null,recording=false,mediaRec=null,audioChunks=[];
function showTranscript(label,finalText,interim){
  $('transcript').hidden=false; $('transcriptLabel').textContent=label;
  $('transcriptText').innerHTML=esc(finalText||'')+(interim?` <span class="interim">${esc(interim)}</span>`:'');
}
$('mic').onclick=async()=>{
  if(recording){ if(recog)recog.stop(); if(mediaRec&&mediaRec.state!=='inactive')mediaRec.stop(); return; }
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  recording=true; $('mic').classList.add('listening'); $('mic').querySelector('span').textContent='Stop';
  showTranscript('Listening — speak now','','…');
  // Record audio too, so Deepgram on the server can transcribe if browser speech fails.
  try{ const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    mediaRec=new MediaRecorder(stream); audioChunks=[];
    mediaRec.ondataavailable=e=>audioChunks.push(e.data);
    mediaRec.onstop=async()=>{ stream.getTracks().forEach(t=>t.stop());
      if($('prompt').value.trim()) return; // browser speech already worked
      showTranscript('Transcribing with Deepgram…','','');
      try{ const blob=new Blob(audioChunks,{type:mediaRec.mimeType||'audio/webm'});
        const b64=await new Promise(r=>{const fr=new FileReader();fr.onload=()=>r(String(fr.result).split(',')[1]);fr.readAsDataURL(blob);});
        const d=await api('/api/voice/transcribe',{audioBase64:b64,mimeType:blob.type});
        if(d.transcript){ $('prompt').value=d.transcript; showTranscript('Heard you ('+(d.provider||'voice')+')',d.transcript,''); }
        else showTranscript('Could not transcribe','Try again closer to the mic, or type it.','');
      }catch(e){ showTranscript('Transcription failed',e.message,''); }
    };
    mediaRec.start();
  }catch(e){ /* mic permission denied; speech recognition may still prompt */ }
  if(!SR){ $('status').textContent='Recording… tap Stop and Deepgram will transcribe.'; return; }
  recog=new SR(); recog.lang='en-US'; recog.interimResults=true; recog.continuous=true;
  let finalText='';
  recog.onresult=e=>{ let interim='';
    for(let i=e.resultIndex;i<e.results.length;i++){
      if(e.results[i].isFinal) finalText+=e.results[i][0].transcript+' ';
      else interim+=e.results[i][0].transcript;
    }
    $('prompt').value=(finalText+interim).trim();
    showTranscript('Listening — live transcript',finalText.trim(),interim);
  };
  recog.onerror=e=>{ showTranscript('Voice error',' '+(e.error||'')+' — recording will be sent to Deepgram when you tap Stop.',''); };
  recog.onend=()=>{ recording=false; $('mic').classList.remove('listening'); $('mic').querySelector('span').textContent='Speak';
    if(finalText.trim()) showTranscript('Heard you — review, then Create app',finalText.trim(),'');
    if(mediaRec&&mediaRec.state!=='inactive'&&!finalText.trim()) mediaRec.stop();
    else if(mediaRec&&mediaRec.state!=='inactive'){ mediaRec.onstop=null; mediaRec.stop(); }
  };
  try{ recog.start(); }catch(e){}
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
['library','stage','publishPanel','memoryCard','approvalsAnchor'].forEach(id=>{const el=$(id);if(el)spy.observe(el);});
window.addEventListener('scroll',()=>{if(window.scrollY<240)setNav('workspace');},{passive:true});
renderAuth(); renderDashboard();
(async()=>{ try{ await loadState(); }catch(e){ $('status').textContent=e.message; } })();
/* ---------- Visual site editor + payments ---------- */
let currentPage='home';
const IMAGE_CHOICES=[
 'https://images.unsplash.com/photo-1441986300917-64674bd600d8?w=1200&q=80',
 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=1200&q=80',
 'https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?w=1200&q=80',
 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=1200&q=80',
 'https://images.unsplash.com/photo-1483985988355-763728e1935b?w=1200&q=80',
 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=1200&q=80',
 'https://images.unsplash.com/photo-1556742049-0cfed4f6a45d?w=1200&q=80',
 'https://images.unsplash.com/photo-1461988320302-91bde64fc8e4?w=1200&q=80'];
async function saveSite(change){
  try{ const d=await api('/api/genesis/site',{appId:active.id,site:active.site,payments:active.payments,change});
    apps=d.apps; active=d.app; $('siteNote').textContent='Saved ✓ '+change; renderLibrary();
  }catch(e){ $('siteNote').textContent=e.message; }
}
function renderSiteEditor(app){
  const panel=$('siteEditor'); if(!panel) return;
  if(!app.site){ panel.hidden=true; $('paymentsPanel').hidden=true; return; }
  panel.hidden=false; $('paymentsPanel').hidden=false;
  const st=app.site; st.theme=st.theme||{}; st.pages=st.pages||[];
  if(!st.pages.some(p=>(p.slug||p.id)===currentPage)) currentPage=(st.pages[0]&&(st.pages[0].slug||st.pages[0].id))||'home';
  $('previewSite').href=isPublic(app)?publicUrlFor(app):'#';
  $('previewSite').textContent=isPublic(app)?'Preview live site':'Publish below to preview live';
  $('themeRow').innerHTML=`
    <label>Brand name<br><input id="brandName" value="${esc(st.brand||app.title)}" style="padding:10px;border:1px solid #d9dce6;border-radius:10px;font-size:16px"></label>
    <label>Phone<br><input id="brandPhone" value="${esc(st.phone||'')}" placeholder="+234…" style="padding:10px;border:1px solid #d9dce6;border-radius:10px;font-size:16px"></label>
    <label>Main colour<br><input type="color" id="themeAccent" value="${esc(st.theme.accent||app.accent||'#5e6ad2')}"></label>
    <label>Background<br><input type="color" id="themeBg" value="${esc(st.theme.bg||st.theme.background||'#ffffff')}"></label>
    <label>Text colour<br><input type="color" id="themeInk" value="${esc(st.theme.ink||st.theme.text||'#111827')}"></label>
    <button class="primary small" id="saveTheme">Save brand & colours</button>
    <button class="ghost small" id="addPage">+ Add page</button>`;
  $('saveTheme').onclick=()=>{ st.brand=$('brandName').value; st.phone=$('brandPhone').value;
    st.theme.accent=$('themeAccent').value; st.theme.bg=$('themeBg').value; st.theme.background=$('themeBg').value;
    st.theme.ink=$('themeInk').value; st.theme.text=$('themeInk').value; app.accent=st.theme.accent; saveSite('Brand & colours updated'); };
  $('addPage').onclick=()=>{ const name=prompt('New page name'); if(!name)return;
    const slug=name.toLowerCase().replace(/[^a-z0-9]+/g,'-');
    st.pages.push({id:slug,slug,title:name,nav:name,sections:[{id:'s'+Date.now(),type:'text',heading:name,body:'Write something great here.',image:IMAGE_CHOICES[0]}]});
    currentPage=slug; saveSite('Added page '+name).then(()=>renderSiteEditor(active)); };
  $('pageList').innerHTML=st.pages.map(p=>`<button class="${(p.slug||p.id)===currentPage?'on':''}" data-page="${esc(p.slug||p.id)}">${esc(p.nav||p.title||p.slug)}</button>`).join('');
  document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>{currentPage=b.dataset.page;renderSiteEditor(active);});
  const page=st.pages.find(p=>(p.slug||p.id)===currentPage)||st.pages[0];
  $('sectionList').innerHTML=(page.sections||[]).map((sec,i)=>`
    <div class="section-card"><b>${esc(sec.type||'section')}</b>
      ${sec.image?`<img src="${esc(sec.image)}" alt="">`:''}
      <label>Heading</label><input data-sec="${i}" data-k="heading" value="${esc(sec.heading||sec.title||'')}">
      <label>Text</label><textarea rows="3" data-sec="${i}" data-k="body">${esc(sec.body||sec.subheading||sec.text||'')}</textarea>
      <label>Button text</label><input data-sec="${i}" data-k="cta" value="${esc(sec.cta||sec.ctaText||'')}">
      <label>Image URL (paste your own or pick below)</label><input data-sec="${i}" data-k="image" value="${esc(sec.image||'')}">
      <div class="image-row">${IMAGE_CHOICES.map(u=>`<button data-img="${i}" data-url="${u}" class="${sec.image===u?'on':''}"><img src="${u}" alt=""></button>`).join('')}</div>
      <label>Upload image</label><input type="file" accept="image/*" data-upload="${i}">
      <div class="row" style="margin-top:10px"><button class="primary small" data-savesec="${i}">Save section</button>
      <button class="ghost small" data-delsec="${i}">Delete</button></div>
    </div>`).join('')
    +`<button class="ghost small" id="addSection">+ Add section</button>
      <button class="ghost small" id="delPage">Delete this page</button>`;
  document.querySelectorAll('[data-savesec]').forEach(b=>b.onclick=()=>{
    const i=+b.dataset.savesec;
    document.querySelectorAll(`[data-sec="${i}"]`).forEach(inp=>{ page.sections[i][inp.dataset.k]=inp.value; if(inp.dataset.k==='body')page.sections[i].subheading=inp.value; if(inp.dataset.k==='image'&&page.sections[i].type==='hero'&&st.hero)st.hero.image=inp.value; });
    saveSite('Section updated').then(()=>renderSiteEditor(active)); });
  document.querySelectorAll('[data-delsec]').forEach(b=>b.onclick=()=>{ page.sections.splice(+b.dataset.delsec,1); saveSite('Section deleted').then(()=>renderSiteEditor(active)); });
  document.querySelectorAll('[data-img]').forEach(b=>b.onclick=()=>{ page.sections[+b.dataset.img].image=b.dataset.url; saveSite('Image changed').then(()=>renderSiteEditor(active)); });
  document.querySelectorAll('[data-upload]').forEach(inp=>inp.onchange=()=>{
    const f=inp.files[0]; if(!f)return; const r=new FileReader();
    r.onload=()=>{ page.sections[+inp.dataset.upload].image=r.result; saveSite('Image uploaded').then(()=>renderSiteEditor(active)); };
    r.readAsDataURL(f); });
  $('addSection').onclick=()=>{ page.sections.push({id:'s'+Date.now(),type:'text',heading:'New section',body:'Tell your story here.',image:IMAGE_CHOICES[1]}); saveSite('Section added').then(()=>renderSiteEditor(active)); };
  $('delPage').onclick=()=>{ if(st.pages.length<=1)return; st.pages=st.pages.filter(p=>p!==page); currentPage=st.pages[0].slug||st.pages[0].id; saveSite('Page deleted').then(()=>renderSiteEditor(active)); };
  // Products
  const prods=st.products||[];
  $('productEditor').innerHTML=prods.length?`<h3 style="margin:20px 0 10px">Products & prices</h3>`+prods.map((pr,i)=>`
    <div class="section-card"><label>Product name</label><input data-prod="${i}" data-k="name" value="${esc(pr.name||pr.title||'')}">
    <label>Price</label><input data-prod="${i}" data-k="price" type="number" step="0.01" value="${esc(pr.price??'')}">
    <label>Image URL</label><input data-prod="${i}" data-k="image" value="${esc(pr.image||'')}">
    <div class="row" style="margin-top:10px"><button class="primary small" data-saveprod="${i}">Save product</button></div></div>`).join(''):'';
  document.querySelectorAll('[data-saveprod]').forEach(b=>b.onclick=()=>{
    const i=+b.dataset.saveprod;
    document.querySelectorAll(`[data-prod="${i}"]`).forEach(inp=>{ prods[i][inp.dataset.k]=inp.dataset.k==='price'?Number(inp.value):inp.value; });
    saveSite('Product updated'); });
  renderPayments(app);
}
function renderPayments(app){
  const pay=app.payments||(app.payments={provider:'paystack',currency:'NGN'});
  $('payGrid').innerHTML=`
   <div class="pay-card"><h3>Paystack <span class="setup-badge">Nigeria / Africa</span></h3>
    <p class="hint">Your Paystack subaccount receives the money. GENESIS commission is taken automatically per sale (transaction charge).</p>
    <label>Subaccount code</label><input id="paySub" placeholder="ACCT_xxxxxxxx" value="${esc(pay.paystackSubaccount||'')}">
    <label>Currency</label><select id="payCur"><option ${pay.currency==='NGN'?'selected':''}>NGN</option><option ${pay.currency==='USD'?'selected':''}>USD</option><option ${pay.currency==='GHS'?'selected':''}>GHS</option><option ${pay.currency==='KES'?'selected':''}>KES</option></select>
    <button class="primary small" id="savePaystack" style="margin-top:10px">Use Paystack</button></div>
   <div class="pay-card"><h3>Stripe Connect <span class="setup-badge">Global</span></h3>
    <p class="hint">Your connected Stripe account receives the money. GENESIS commission is the application fee on each checkout.</p>
    <label>Connected account ID</label><input id="payStripe" placeholder="acct_xxxxxxxx" value="${esc(pay.connectedAccountId||'')}">
    <button class="primary small" id="saveStripe" style="margin-top:10px">Use Stripe</button></div>`;
  $('savePaystack').onclick=()=>{ pay.provider='paystack'; pay.paystackSubaccount=$('paySub').value.trim(); pay.currency=$('payCur').value;
    saveSite('Paystack connected').then(()=>$('payNote').textContent='Paystack saved. Checkout on your site now routes money to your subaccount (platform Paystack key must be set by GENESIS admin).'); };
  $('saveStripe').onclick=()=>{ pay.provider='stripe'; pay.connectedAccountId=$('payStripe').value.trim(); pay.currency='USD';
    saveSite('Stripe connected').then(()=>$('payNote').textContent='Stripe saved. Checkout routes money to your connected account (platform Stripe key must be set by GENESIS admin).'); };
}
