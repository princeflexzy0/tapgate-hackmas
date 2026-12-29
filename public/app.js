'use strict';
const $=id=>document.getElementById(id);
const ic=(n,c='')=>`<svg class="icon ${c}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let apps=[],active=null,memory=null,pricing=[],query='',editingId=null;

let user=null; /* server session is authoritative; no client user key */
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

async function api(path,body){ const r=await fetch(path,{method:body?'POST':'GET',credentials:'same-origin',
  headers:{'content-type':'application/json'},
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
      :app.deployed?`<div class="slug">Ready to publish at <strong>${esc(location.host||'GENESIS')}/a/${esc(app.slug)}</strong><br>Locked — only you can open it until you publish.</div>`:''}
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
let lastPreviewUrl='';let lastPreviewAppId=null;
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
  urlInput.placeholder=app.slug?`${location.host||'GENESIS'}/a/${app.slug} — publish to activate`:'Publish to create your link';
  $('copyPublishUrl').disabled=!pub||!url;
  const open=$('openPublishUrl'); open.hidden=!pub||!url; if(url) open.href=url;
  $('publishHint').textContent=pub
    ?'Anyone with this link can open your app. Your editor and records stay private here.'
    :(window.__planLimits&&window.__planLimits.planId==='free'?'Free taste: private watermarked preview only. Starter ($5/mo) unlocks publishing this app.':'Only you can open this app right now. Publishing makes the link above live.');
  if(lastPreviewAppId&&lastPreviewAppId!==app.id)lastPreviewUrl='';
  const pUrl=$('previewUrl');
  if(pUrl){ const activePreview=Boolean(app.previewActive);
    pUrl.value=lastPreviewUrl||'';
    pUrl.placeholder=activePreview?'Preview link is active — create a new one to copy/share it':'Create a preview link to share';
    $('copyPreviewUrl').disabled=!lastPreviewUrl;
    const po=$('openPreviewUrl'); po.hidden=!lastPreviewUrl; if(lastPreviewUrl)po.href=lastPreviewUrl;
    $('revokePreview').hidden=!activePreview;
    $('previewHint').textContent=activePreview
      ?('Preview is live until '+new Date(app.previewExpiresAt).toLocaleDateString()+'. Anyone with the link can look — checkout and forms are off. Revoke any time.')
      :'No preview link yet. Creating a new one replaces the old link.'; }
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
async function createPreview(openAfter){
  if(!active||publishBusy)return;
  publishBusy=true; renderPublish(active); setPublishNote('Creating your preview link…');
  try{ const d=await api('/api/genesis/preview',{appId:active.id,action:'create'});
    lastPreviewUrl=d.previewUrl||''; lastPreviewAppId=active.id; mergePublishResponse(d);
    setPublishNote(d.note||'Preview link ready — read-only, expires in 7 days.');
    if(openAfter&&lastPreviewUrl)window.open(lastPreviewUrl,'_blank','noopener');
  }catch(e){ setPublishNote(e.message||'Could not create preview. Sign in first, then try again.',true); }
  finally{ publishBusy=false; if(active)renderPublish(active); }
}
$('createPreview').onclick=()=>createPreview(true);
$('revokePreview').onclick=async()=>{
  if(!active||publishBusy)return; publishBusy=true; renderPublish(active);
  try{ const d=await api('/api/genesis/preview',{appId:active.id,action:'revoke'});
    lastPreviewUrl=''; mergePublishResponse(d); setPublishNote(d.note||'Preview link revoked.');
  }catch(e){ setPublishNote(e.message||'Could not revoke preview.',true); }
  finally{ publishBusy=false; if(active)renderPublish(active); }
};
$('copyPreviewUrl').onclick=async()=>{
  if(!lastPreviewUrl)return; const ok=await copyText(lastPreviewUrl);
  setPublishNote(ok?'Preview link copied — share it with anyone. They can look, not buy.':lastPreviewUrl,!ok);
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
      {credentials:'same-origin'});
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

/* Provider/env internals are never shown to users (2026-12-29).
   Only plain product state: payments on/off + plan limits. */
let paymentsConfigured=false;
function setProviderState(d){ if(!d)return;
  if(typeof d.paymentsConfigured==='boolean')paymentsConfigured=d.paymentsConfigured;
  if(d.planLimits)window.__planLimits=d.planLimits;
  const payLine=$('payModeLine');
  if(payLine)payLine.textContent=paymentsConfigured
    ?'Card payment is on. Connect your bank below and customer money lands in your account.'
    :'Card payment is being switched on — you can publish now and connect your bank when it opens.';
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
    const llm=d.llm||{};
    const llmName={gemini:'Gemini',openai:'OpenAI',anthropic:'Claude'}[String(llm.provider||'').replace('-connector','')];
    $('status').textContent=llm.fallback
      ? `Your app is ready — built by the built-in builder (AI model unavailable${llm.error?.reason?': '+llm.error.reason.replace(/_/g,' '):''}). Use it, edit it, or tell GENESIS what to change.`
      : `Your app is ready${llmName?' — designed by '+llmName:''}${llm.note?' ('+llm.note+')':''}. Use it, edit it, or tell GENESIS what to change.`;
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
    :`<button class="signinbtn" data-signin data-auth-mode="sign-up" type="button">Create account</button><button class="signinlink" data-signin data-auth-mode="sign-in" type="button">Sign in</button>`;
  $('authArea').innerHTML=html; $('authAreaMobile').innerHTML=html;
  document.querySelectorAll('[data-signin]').forEach(b=>b.onclick=()=>openAuth(b.dataset.authMode||'sign-in'));
  document.querySelectorAll('#signOut').forEach(b=>b.onclick=async()=>{try{await api('/api/auth/signout',{});}catch(e){}
    user=null; renderAuth(); await loadState(); $('status').textContent='Signed out. Private workspace locked — guest demo is separate.';});
}
let authMode='sign-up';
function setAuthMode(mode){ authMode=mode==='sign-in'?'sign-in':'sign-up';
  const up=authMode==='sign-up';
  $('authTitle').textContent=up?'Create your GENESIS account':'Sign in to GENESIS';
  $('authIntro').textContent=up?'Free to start. Create your account with email + password — your private workspace, apps, memory and approvals.':'Sign in with your email + password to open your private workspace.';
  const pw=$('authPassword'); if(pw){pw.autocomplete=up?'new-password':'current-password';pw.placeholder=up?'At least 8 characters':'Your password';}
  const nm=$('authName'); if(nm&&nm.previousElementSibling){nm.hidden=!up;nm.previousElementSibling.hidden=!up;}
  $('authSubmitLabel').textContent=up?'Create account':'Sign in';
  document.querySelectorAll('[data-auth-toggle]').forEach(b=>{const on=b.dataset.authToggle===authMode;b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on));});
  $('authNote').textContent=''; }
document.querySelectorAll('[data-auth-toggle]').forEach(b=>b.onclick=()=>setAuthMode(b.dataset.authToggle));
setAuthMode('sign-up');
document.querySelectorAll('#authName,#authEmail,#authPassword').forEach(el=>el.addEventListener('keydown',e=>{if(e.key==='Enter')$('authSubmit').click();}));
$('authCancel').onclick=()=>{$('authModal').hidden=true;};
$('authModal').addEventListener('click',e=>{if(e.target.id==='authModal')$('authModal').hidden=true;});
$('authSubmit').onclick=async()=>{
  try{ const d=await api('/api/auth/signin',{name:$('authName').value,email:$('authEmail').value,password:$('authPassword').value,mode:authMode});
    if(d.requiresAuth&&d.authUrl){ $('authNote').textContent='Redirecting to WorkOS…'; location.href=d.authUrl; return; }
    user=d.user&&d.user.signedIn?{name:d.user.name,email:d.user.email}:null;
    $('authModal').hidden=true; renderAuth(); applyState(d);
    $('status').textContent=`Welcome, ${user.name}. Your private workspace is ready.`;
  }catch(e){ $('authNote').textContent=e.message; } };
function applyState(d){
  if(d.user) user=d.user.signedIn?{name:d.user.name,email:d.user.email}:null;
  renderAuth();
  setProviderState(d);
  apps=d.genesis.apps||[]; memory=d.memory; pricing=d.pricing||pricing; window.__scale=d; if(typeof renderScale==='function')renderScale(d);
  const a=apps.find(x=>x.id===d.genesis.activeId)||apps[0];
  if(a) renderApp(a); else { $('stage').hidden=true; active=null; renderLibrary(); renderMemory(); }
}
async function loadState(){ const [state,geo]=await Promise.all([api('/api/state'),api('/api/geo').catch(()=>null)]);
  if(geo&&geo.geo){ window.__geo=geo.geo; state.geo=geo.geo;
    if(state.billing){ const ng=geo.geo.displayCurrency==='NGN';
      const ann=i=>({...i,displayCurrency:geo.geo.displayCurrency,displayPrice:ng?i.priceNgn:i.priceUsd,displayLabel:ng?'₦'+i.priceNgn.toLocaleString():'$'+i.priceUsd});
      state.billing={...state.billing,geo:geo.geo,displayCurrency:geo.geo.displayCurrency,cardOnly:true,channels:['card'],plans:state.billing.plans.map(ann),creditPacks:state.billing.creditPacks.map(ann),plan:ann(state.billing.plan)}; } }
  applyState(state); }
const focusCreate=()=>{$('composer').scrollIntoView({behavior:'smooth',block:'center'});setTimeout(()=>$('prompt').focus(),350);};
$('newAppBtn').onclick=focusCreate;
/* Nav active state: click + scrollspy across sidebar and mobile bar */
function setNav(id){document.querySelectorAll('[data-nav]').forEach(a=>a.classList.toggle('active',a.dataset.nav===id));}
document.querySelectorAll('[data-nav]').forEach(a=>a.addEventListener('click',()=>setNav(a.dataset.nav)));
const spy=new IntersectionObserver(es=>{es.forEach(e=>{if(e.isIntersecting&&!e.target.hidden&&window.scrollY>240)setNav(e.target.id);});},
  {rootMargin:'-20% 0px -65% 0px'});
['library','stage','publishPanel','memoryCard','approvalsAnchor','demoPanel'].forEach(id=>{const el=$(id);if(el)spy.observe(el);});
window.addEventListener('scroll',()=>{if(window.scrollY<240)setNav('workspace');},{passive:true});
renderAuth(); renderDashboard();
(async()=>{ try{ await loadState(); await verifyBillingReturn(); const q=new URLSearchParams(location.search); const want=q.get('auth'); const plan=q.get('plan');
  if(plan&&['personal','pro','team'].includes(plan)){
    history.replaceState(null,'',location.pathname);
    const panel=$('scalePanel'); if(panel)panel.scrollIntoView({behavior:'smooth'});
    if(user){ const btn=document.querySelector(`[data-plan="${plan}"]`);
      if(btn&&!btn.disabled)billingNote('Tap “Choose '+plan[0].toUpperCase()+plan.slice(1)+'” to open secure Paystack checkout.',true); }
    else openAuth('sign-up');
  }
  else if(!user&&(want==='sign-up'||want==='sign-in')){ openAuth(want); history.replaceState(null,'',location.pathname); }
 }catch(e){ $('status').textContent=e.message; } })();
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
/* Brand mark (auto logo): mirrors src/site.js normaliseBrandMark defaults. */
const BM_STYLES=[['gradient','Gradient'],['solid','Solid'],['outline','Outline'],['soft','Soft']];
const BM_SHAPES=[['rounded','Rounded'],['circle','Circle'],['square','Square'],['pill','Pill'],['diamond','Diamond']];
const BM_ICONS=[['','No icon'],['✦','Sparkle ✦'],['◆','Diamond ◆'],['●','Dot ●'],['▲','Triangle ▲'],['✿','Flower ✿'],['⚡','Bolt ⚡'],['★','Star ★'],['♥','Heart ♥']];
const bmColour=(v,f)=>/^#[0-9a-f]{6}$/i.test(v||'')?v:f;
function brandMarkOf(st,app){
  const bm=st.brandMark&&typeof st.brandMark==='object'?st.brandMark:{};
  const colors=bm.colors||bm.colours||{};
  const words=String(st.brand||app.title||'S').split(/[^A-Za-z0-9&]+/)
    .filter(w=>w&&!['and','the','of','for','&'].includes(w.toLowerCase()));
  return {
    initials:String(bm.initials||words.slice(0,2).map(w=>w[0]).join('')||'S')
      .replace(/[^A-Za-z0-9&]/g,'').slice(0,3).toUpperCase()||'S',
    style:BM_STYLES.some(([v])=>v===bm.style)?bm.style:'gradient',
    shape:BM_SHAPES.some(([v])=>v===bm.shape)?bm.shape:'rounded',
    icon:bm.icon===undefined?'✦':(BM_ICONS.some(([v])=>v===bm.icon)?bm.icon:''),
    colors:{
      primary:bmColour(colors.primary||bm.primary,bmColour(st.theme.primary,bmColour(st.theme.accent,app.accent||'#4f46e5'))),
      accent:bmColour(colors.accent||bm.accent,bmColour(st.theme.accent,'#db2777')),
      foreground:bmColour(colors.foreground||colors.text||bm.foreground,'#ffffff')},
    logoUrl:bm.logoUrl||bm.imageUrl||st.logoUrl||''};
}
function brandMarkPreview(bm){
  const c=bm.colors;
  const bg=bm.logoUrl?'#fff':bm.style==='gradient'?`linear-gradient(135deg,${c.primary},${c.accent})`
    :bm.style==='solid'?c.primary:bm.style==='soft'?`color-mix(in srgb,${c.primary} 14%,#fff)`:'transparent';
  const fg=(bm.style==='outline'||bm.style==='soft')?c.primary:c.foreground;
  const radius={rounded:'13px',circle:'50%',square:'6px',pill:'999px',diamond:'10px'}[bm.shape]||'13px';
  const diamond=bm.shape==='diamond';
  const inner=bm.logoUrl
    ?`<img src="${esc(bm.logoUrl)}" alt="" style="width:100%;height:100%;object-fit:contain">`
    :`<span style="display:block;${diamond?'transform:rotate(-45deg);':''}font-size:${bm.initials.length>=3?15:bm.initials.length===2?19:24}px">${esc(bm.initials)}</span>`
      +(bm.icon?`<span style="position:absolute;top:-7px;right:-7px;width:18px;height:18px;border-radius:50%;display:grid;place-items:center;background:${c.accent};color:#fff;font-size:10px;border:2px solid #fff;${diamond?'transform:rotate(-45deg);':''}">${esc(bm.icon)}</span>`:'');
  return `<span aria-hidden="true" style="position:relative;width:${bm.shape==='pill'?'auto':'48px'};min-width:48px;height:48px;padding:${bm.shape==='pill'?'0 14px':bm.logoUrl?'4px':'0'};box-sizing:border-box;border-radius:${radius};display:grid;place-items:center;background:${bg};color:${fg};border:${bm.style==='outline'&&!bm.logoUrl?`2px solid ${c.primary}`:bm.logoUrl?'1px solid #e5e7eb':'0'};font-weight:800;line-height:1;${diamond?'transform:rotate(45deg) scale(.84);':''}${bm.logoUrl?'overflow:hidden;':''}">${inner}</span>`;
}
function renderSiteEditor(app){
  const panel=$('siteEditor'); if(!panel) return;
  if(!app.site){ panel.hidden=true; $('paymentsPanel').hidden=true; return; }
  panel.hidden=false; $('paymentsPanel').hidden=false;
  const st=app.site; st.theme=st.theme||{}; st.pages=st.pages||[];
  if(!st.pages.some(p=>(p.slug||p.id)===currentPage)) currentPage=(st.pages[0]&&(st.pages[0].slug||st.pages[0].id))||'home';
  const pv=$('previewSite');
  pv.href=isPublic(app)?publicUrlFor(app):(lastPreviewUrl||'#');
  pv.textContent=isPublic(app)?'Open live site':'👁 Preview my site (free)';
  pv.onclick=isPublic(app)?null:(e)=>{e.preventDefault();document.getElementById('publishPanel')?.scrollIntoView({behavior:'smooth'});createPreview(true);};
  const bm=brandMarkOf(st,app); st.brandMark=bm;
  const bmSelect=(id,options,value)=>`<select id="${id}" style="padding:10px;border:1px solid #d9dce6;border-radius:10px;font-size:16px;background:#ffe0b8">${options.map(([v,label])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(label)}</option>`).join('')}</select>`;
  const bmInput='padding:10px;border:1px solid #d9dce6;border-radius:10px;font-size:16px';
  $('themeRow').innerHTML=`
    <label>Brand name<br><input id="brandName" value="${esc(st.brand||app.title)}" style="${bmInput}"></label>
    <label>Phone (shows in your site footer, contact page &amp; WhatsApp button)<br><input id="brandPhone" value="${esc(st.phone||'')}" placeholder="+234…" style="${bmInput}"></label>
    <label>Main colour<br><input type="color" id="themeAccent" value="${esc(bmColour(st.theme.accent,app.accent||'#5e6ad2'))}"></label>
    <label>Background<br><input type="color" id="themeBg" value="${esc(bmColour(st.theme.bg||st.theme.background,'#ffffff'))}"></label>
    <label>Text colour<br><input type="color" id="themeInk" value="${esc(bmColour(st.theme.ink||st.theme.text,'#111827'))}"></label>
    <button class="primary small" id="saveTheme">Save brand & colours</button>
    <button class="ghost small" id="addPage">+ Add page</button>
    <div style="flex-basis:100%;border:1px solid #e5e7eb;border-radius:14px;padding:14px;background:#ffe0b8">
      <div class="row wrap" style="align-items:center;gap:14px">
        <span id="bmPreview">${brandMarkPreview(bm)}</span>
        <div><b>Logo / brand mark</b>
        <div class="hint" style="margin:0">Auto-made from your brand. It shows in the nav, footer and login, and becomes your favicon. Edit it, or use your own logo image.</div></div>
      </div>
      <div class="row wrap" style="margin-top:12px;align-items:end">
        <label>Initials<br><input id="bmInitials" maxlength="3" value="${esc(bm.initials)}" style="${bmInput};width:80px;text-transform:uppercase"></label>
        <label>Style<br>${bmSelect('bmStyle',BM_STYLES,bm.style)}</label>
        <label>Shape<br>${bmSelect('bmShape',BM_SHAPES,bm.shape)}</label>
        <label>Icon<br>${bmSelect('bmIcon',BM_ICONS,bm.icon)}</label>
        <label>Mark colour<br><input type="color" id="bmPrimary" value="${esc(bm.colors.primary)}"></label>
        <label>Accent colour<br><input type="color" id="bmAccent" value="${esc(bm.colors.accent)}"></label>
        <label>Initials colour<br><input type="color" id="bmForeground" value="${esc(bm.colors.foreground)}"></label>
      </div>
      <div class="row wrap" style="margin-top:12px;align-items:end">
        <label style="flex:1;min-width:220px">Logo image URL (optional — replaces initials)<br>
          <input id="bmLogoUrl" placeholder="https://…/logo.png" value="${esc(bm.logoUrl.startsWith('data:')?'':bm.logoUrl)}" style="${bmInput};width:100%;box-sizing:border-box"></label>
        <label>Upload your logo<br><input type="file" id="bmLogoUpload" accept="image/png,image/jpeg,image/webp,image/gif" style="font-size:14px"></label>
        <button class="primary small" id="bmLogoSave" type="button">Save logo</button>
        ${bm.logoUrl?'<button class="ghost small" id="bmLogoRemove" type="button">Remove logo image</button>':''}
        <span class="hint" id="bmLogoStatus" role="status">${bm.logoUrl?'Your logo is saved — it shows in your site nav, footer and browser tab.':'Pick an image, check the preview on the left, then tap Save logo.'}</span>
      </div>
      ${bm.logoUrl.startsWith('data:')?'<p class="hint">Your uploaded logo image is in use. Paste a URL and Save to replace it, or remove it to go back to initials.</p>':''}
    </div>`;
  const readBrandMark=logoOverride=>{
    const url=$('bmLogoUrl').value.trim();
    return {initials:$('bmInitials').value.replace(/[^A-Za-z0-9&]/g,'').slice(0,3).toUpperCase()||bm.initials,
      style:$('bmStyle').value,shape:$('bmShape').value,icon:$('bmIcon').value,
      colors:{primary:$('bmPrimary').value,accent:$('bmAccent').value,foreground:$('bmForeground').value},
      logoUrl:logoOverride!==undefined?logoOverride:(url||(bm.logoUrl.startsWith('data:')?bm.logoUrl:''))};
  };
  const refreshBmPreview=()=>{ $('bmPreview').innerHTML=brandMarkPreview(readBrandMark()); };
  ['bmInitials','bmStyle','bmShape','bmIcon','bmPrimary','bmAccent','bmForeground','bmLogoUrl']
    .forEach(id=>{ $(id).addEventListener('input',refreshBmPreview); $(id).addEventListener('change',refreshBmPreview); });
  let pendingLogo=null;
  const downscale=(file,max,cb)=>{ const img=new Image(); const url=URL.createObjectURL(file);
    img.onload=()=>{ const scale=Math.min(1,max/Math.max(img.width,img.height));
      const c=document.createElement('canvas');
      c.width=Math.max(1,Math.round(img.width*scale)); c.height=Math.max(1,Math.round(img.height*scale));
      c.getContext('2d').drawImage(img,0,0,c.width,c.height); URL.revokeObjectURL(url);
      cb(c.toDataURL(file.type==='image/png'?'image/png':'image/jpeg',0.9)); };
    img.onerror=()=>{ const r=new FileReader(); r.onload=()=>cb(r.result); r.readAsDataURL(file); };
    img.src=url; };
  $('bmLogoUpload').onchange=()=>{
    const f=$('bmLogoUpload').files[0]; if(!f)return;
    if(!/^image\/(png|jpe?g|webp|gif)$/.test(f.type)){ $('bmLogoStatus').textContent='Logo must be a PNG, JPG, WebP or GIF image.'; return; }
    $('bmLogoStatus').textContent='Preparing your logo…';
    downscale(f,512,dataUrl=>{ pendingLogo=dataUrl;
      $('bmPreview').innerHTML=brandMarkPreview(readBrandMark(dataUrl));
      $('bmLogoStatus').textContent='Logo picked — that is how it will look. Tap Save logo to keep it.'; }); };
  $('bmLogoSave').onclick=()=>{
    const url=$('bmLogoUrl').value.trim();
    if(!pendingLogo&&!url&&!bm.logoUrl){ $('bmLogoStatus').textContent='Pick a logo image first, then tap Save logo.'; return; }
    st.brandMark=readBrandMark(pendingLogo||undefined); st.logoUrl=st.brandMark.logoUrl;
    $('bmLogoStatus').textContent='Saving logo…';
    saveSite('Logo saved').then(()=>{ renderSiteEditor(active);
      const n=$('bmLogoStatus'); if(n)n.textContent='Logo saved ✓ It now shows in your site nav, footer and browser tab.'; }); };
  if($('bmLogoRemove')) $('bmLogoRemove').onclick=()=>{
    st.brandMark=readBrandMark(''); st.logoUrl='';
    saveSite('Logo image removed — back to initials').then(()=>renderSiteEditor(active)); };
  $('saveTheme').onclick=()=>{ st.brand=$('brandName').value; st.phone=$('brandPhone').value;
    st.theme.accent=$('themeAccent').value; st.theme.bg=$('themeBg').value; st.theme.background=$('themeBg').value;
    st.theme.ink=$('themeInk').value; st.theme.text=$('themeInk').value; app.accent=st.theme.accent;
    st.brandMark=readBrandMark(); st.logoUrl=st.brandMark.logoUrl;
    saveSite('Brand, colours & logo updated'); };
  $('addPage').onclick=()=>{ const name=prompt('New page name'); if(!name)return;
    const slug=name.toLowerCase().replace(/[^a-z0-9]+/g,'-');
    st.pages.push({id:slug,slug,title:name,nav:name,sections:[{id:'s'+Date.now(),type:'text',heading:name,body:'Write something great here.',image:IMAGE_CHOICES[0]}]});
    currentPage=slug; saveSite('Added page '+name).then(()=>renderSiteEditor(active)); };
  $('pageList').innerHTML=st.pages.map(p=>`<button class="${(p.slug||p.id)===currentPage?'on':''}" data-page="${esc(p.slug||p.id)}">${esc(p.nav||p.title||p.slug)}</button>`).join('');
  document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>{currentPage=b.dataset.page;renderSiteEditor(active);});
  const page=st.pages.find(p=>(p.slug||p.id)===currentPage)||st.pages[0];
  $('sectionList').innerHTML=(page.sections||[]).map((sec,i)=>`
    <div class="section-card"><b>${esc({hero:'Top banner',features:'Feature list',products:'Products',pricing:'Pricing plans',testimonials:'Customer reviews',faq:'Questions & answers',cta:'Call-to-action banner',text:'Text block',form:'Form',gallery:'Photo gallery'}[sec.type]||sec.type||'Section')}</b> <span class="hint">— shows on your ${esc(page.nav||page.title||'page')} page</span>
      ${sec.image?`<img src="${esc(sec.image)}" alt="">`:''}
      <label>Heading (big words visitors read first)</label><input data-sec="${i}" data-k="heading" value="${esc(sec.heading||sec.title||'')}">
      <label>Text under the heading</label><textarea rows="3" data-sec="${i}" data-k="body">${esc(sec.body||sec.subheading||sec.text||'')}</textarea>
      <label>Button words</label><input data-sec="${i}" data-k="cta" value="${esc(sec.cta||sec.ctaText||'')}">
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
    const f=inp.files[0]; if(!f)return;
    downscale(f,1200,dataUrl=>{ page.sections[+inp.dataset.upload].image=dataUrl;
      saveSite('Image uploaded').then(()=>renderSiteEditor(active)); }); });
  $('addSection').onclick=()=>{ page.sections.push({id:'s'+Date.now(),type:'text',heading:'New section',body:'Tell your story here.',image:IMAGE_CHOICES[1]}); saveSite('Section added').then(()=>renderSiteEditor(active)); };
  $('delPage').onclick=()=>{ if(st.pages.length<=1)return; st.pages=st.pages.filter(p=>p!==page); currentPage=st.pages[0].slug||st.pages[0].id; saveSite('Page deleted').then(()=>renderSiteEditor(active)); };
  // Products
  const prods=st.products||[];
  $('productEditor').innerHTML=prods.length?`<h3 style="margin:20px 0 10px">Products, prices &amp; stock (your inventory)</h3><p class="hint">These are the items visitors buy on your shop page. Stock = how many you have left; 0 shows as sold out.</p>`+prods.map((pr,i)=>`
    <div class="section-card"><label>Product name</label><input data-prod="${i}" data-k="name" value="${esc(pr.name||pr.title||'')}">
    <label>Price (₦)</label><input data-prod="${i}" data-k="price" type="number" step="0.01" value="${esc(pr.price??'')}">
    <label>Stock left (inventory)</label><input data-prod="${i}" data-k="stock" type="number" min="0" step="1" value="${esc(pr.stock??'')}" placeholder="e.g. 14">
    <label>Image URL</label><input data-prod="${i}" data-k="image" value="${esc(pr.image||'')}">
    <div class="row" style="margin-top:10px"><button class="primary small" data-saveprod="${i}">Save product</button></div></div>`).join(''):'';
  document.querySelectorAll('[data-saveprod]').forEach(b=>b.onclick=()=>{
    const i=+b.dataset.saveprod;
    document.querySelectorAll(`[data-prod="${i}"]`).forEach(inp=>{ prods[i][inp.dataset.k]=(inp.dataset.k==='price'||inp.dataset.k==='stock')?Number(inp.value):inp.value; });
    saveSite('Product updated'); });
  renderPayments(app);
}
function renderPayments(app){
  const pay=app.payments||(app.payments={provider:'paystack',currency:'NGN'});
  pay.provider='paystack'; pay.currency='NGN';
  const connected=Boolean(pay.paystackSubaccount);
  const plan=(window.__scale&&window.__scale.billing&&window.__scale.billing.plan)||{name:'Free',commissionPercent:10};
  $('payGrid').innerHTML=`
   <div class="pay-card"><h3>Get paid to your own bank</h3>
    ${connected?`<p class="hint"><b>✓ Bank connected:</b> ${esc(pay.accountName||pay.businessName||'Your account')}
      ${pay.bankName?'· '+esc(pay.bankName):''}${pay.accountLast4?' · account ending '+esc(pay.accountLast4):''}</p>
    <p class="hint">When a customer pays, the money lands in that bank account in naira.
      GENESIS keeps ${esc(pay.commissionPercent??plan.commissionPercent??10)}% commission on your plan — you keep the rest, split automatically. Dollar cards are converted by the customer's bank.</p>
    <button class="ghost small" id="bankChange" type="button">Use a different bank account</button>`
    :`<p class="hint">No codes to copy, nothing technical. Pick your bank, type your account number,
      we show you the account name to confirm, and customer money starts landing in your account.
      GENESIS keeps ${esc(plan.commissionPercent??10)}% per sale on your ${esc(plan.name)} plan — you keep the rest.</p>
    <label>Business name</label><input id="bankBiz" value="${esc((app.site&&app.site.brand)||app.title||'')}" autocomplete="organization">
    <label>Your bank</label><select id="bankCode"><option value="">Loading banks…</option></select>
    <label>Account number (10 digits)</label>
    <input id="bankAcct" inputmode="numeric" autocomplete="off" maxlength="10" placeholder="0123456789">
    <div id="bankConfirm"></div>
    <button class="primary small" id="bankResolve" type="button" style="margin-top:10px">Check my account</button>`}
   </div>`;
  if(connected){ const b=$('bankChange'); if(b)b.onclick=()=>{ pay.paystackSubaccount=''; renderPayments(app); }; return; }
  api('/api/genesis/banks').then(d=>{ const sel=$('bankCode'); if(!sel)return;
    sel.innerHTML='<option value="">Choose your bank</option>'+(d.banks||[])
      .map(b=>`<option value="${esc(b.code)}">${esc(b.name)}</option>`).join('');
  }).catch(()=>{ const sel=$('bankCode'); if(sel)sel.innerHTML='<option value="">Banks unavailable — refresh</option>'; });
  $('bankResolve').onclick=async()=>{
    const bankCode=$('bankCode').value, accountNumber=$('bankAcct').value.replace(/\D/g,'');
    const bankName=$('bankCode').selectedOptions[0]?.textContent||'';
    const box=$('bankConfirm');
    if(!bankCode){ box.innerHTML='<p class="hint">Choose your bank first.</p>'; return; }
    if(accountNumber.length!==10){ box.innerHTML='<p class="hint">Account number must be 10 digits.</p>'; return; }
    box.innerHTML='<p class="hint">Checking with your bank…</p>';
    try{ const d=await api('/api/genesis/bank/resolve',{bankCode,accountNumber});
      box.innerHTML=`<div class="bank-confirm"><p>Account name: <b>${esc(d.accountName)}</b><br>
        ${esc(bankName)} · ending ${esc(d.accountLast4)}</p>
        <p class="hint">Is this you? Money from your customers will land in this account.</p>
        <button class="primary small" id="bankConnect" type="button">Yes — connect this bank</button></div>`;
      $('bankConnect').onclick=async()=>{ $('bankConnect').disabled=true;
        box.innerHTML='<p class="hint">Connecting your bank…</p>';
        try{ const out=await api('/api/genesis/bank/connect',{appId:app.id,bankCode,bankName,
            accountNumber,businessName:$('bankBiz').value});
          apps=out.apps; active=out.app; $('payNote').textContent=out.note||'Bank connected ✓';
          renderPayments(active);
        }catch(e){ box.innerHTML='<p class="hint">'+esc(e.message)+'</p>'; } };
    }catch(e){ box.innerHTML='<p class="hint">'+esc(e.message)+'</p>'; } };
}

/* ---------- Scale: credits, templates, tools, help ---------- */
function renderScale(d){
  if(!$('billingBody')||!d.billing)return;
  const b=d.billing; const sub=b.subscription;
  $('creditPill').innerHTML='<i></i>'+esc(b.plan.name)+' · '+b.balance+' credits';
  const subLine=sub?`<p class="hint"><b>Paystack subscription:</b> ${esc(sub.status||'active')}${sub.nextPaymentDate?' · next payment '+esc(String(sub.nextPaymentDate).slice(0,10)):''}${sub.status==='active'||sub.status==='past_due'?' <button class="ghost small" id="cancelSub" type="button">Cancel auto-renewal</button>':''}</p>`:'';
  const lim=window.__planLimits;
  const limitsHtml=lim?'<div class="plan-limits"><b>Your '+esc(lim.planName)+' plan — what is included and what is limited</b>'
    +'<p class="hint">'+esc(lim.note)+'</p><ul>'
    +lim.features.map(f=>'<li>'+(f.included?'✓ ':'🔒 ')+esc(f.label)+(f.included?'':' — unlocks on '+esc(f.unlock))+'</li>').join('')
    +'</ul></div>':'';
  $('billingBody').innerHTML=limitsHtml+'<div class="plan-grid">'+b.plans.map(p=>`<article class="plan-mini${p.id===b.plan.id?' current':''}"><b>${esc(p.name)}</b><span>${esc(p.displayLabel||('$'+p.priceUsd))}/mo</span><small>${p.creditsOnce?p.monthlyCredits+' credits once':p.monthlyCredits+' credits/mo'} · ${p.publishLimit===0?'no publishing':p.publishLimit?p.publishLimit+' published':'unlimited published'} · ${p.appLimit?p.appLimit+' drafts':'unlimited drafts'}${p.whatsapp?' · WhatsApp':''}${p.screenshot?' · Screenshot recreation':''}</small><button class="ghost small" data-plan="${p.id}" type="button" ${p.id===b.plan.id?'disabled':''}>${p.id===b.plan.id?'Current plan':'Choose '+esc(p.name)}</button></article>`).join('')+'</div>'
   +'<div class="pack-row">'+b.creditPacks.map(p=>`<button class="chip" data-pack="${p.id}" type="button">+${p.credits} credits · ${esc(p.displayLabel||('$'+p.priceUsd))}</button>`).join('')+'</div>'
   +'<p class="hint billing-note" id="billingNote" role="status" aria-live="polite"></p>'
   +subLine
   +(b.sellerCommission?'<p class="hint"><b>Seller commission:</b> '+esc(b.sellerCommission.note)+'</p>':'')
   +'<p class="hint">Costs: create '+b.creditCosts.generate+' · business-in-a-box '+b.creditCosts.businessBox+' · image '+b.creditCosts.image+' · logo '+b.creditCosts.logo+' · screenshot '+b.creditCosts.screenshot+' · memo '+b.creditCosts.memo+' · WhatsApp draft '+b.creditCosts.whatsappDraft+' credits. '+esc(b.note||'Paystack only, card payment.')+'</p>'
   +(b.ledger.length?'<div class="ledger">'+b.ledger.slice(0,5).map(l=>`<span>${esc(l.action)} ${l.credits>0?'+':''}${l.credits}</span>`).join('')+'</div>':'');
  /* Plan/pack clicks are handled by one delegated listener below, so
     re-rendering the billing panel can never leave dead buttons. */
  const cancel=$('cancelSub'); if(cancel)cancel.onclick=cancelSubscription;
  $('templateGrid').innerHTML=(d.templates||[]).map(t=>`<button class="template-card" data-template="${esc(t.id)}" type="button"><small>${esc(t.category)} · ${t.cost} credits</small><b>${esc(t.name)}</b><span>${esc(t.prompt)}</span></button>`).join('');
  document.querySelectorAll('[data-template]').forEach(btn=>btn.onclick=()=>{const t=(window.__scale.templates||[]).find(x=>x.id===btn.dataset.template);if(t){$('prompt').value=t.prompt;$('composer').scrollIntoView({behavior:'smooth'});$('prompt').focus();}});
  $('helpGrid').innerHTML=(d.help||[]).map(h=>`<article class="help-card"><b>${h.step}. ${esc(h.title)}</b><p>${esc(h.body)}</p></article>`).join('');
  if(d.whatsapp)$('whatsappLine').textContent=d.whatsapp.concept+' '+(d.whatsapp.configured?'Your WhatsApp agent is on.':'Drafts work now; sending switches on with Pro.');
}

function billingNote(msg,scroll){
  /* Feedback must appear right under the plan buttons the user just
     tapped — scaleNote sits at the very bottom of this tall panel,
     off-screen on a phone, which made checkout look dead. */
  const n=$('billingNote'); if(n)n.textContent=msg;
  if($('scaleNote'))$('scaleNote').textContent=msg;
  if(scroll&&n)n.scrollIntoView({behavior:'smooth',block:'center'});
}
let checkoutBusy=false;
async function billingCheckout(body,btn){
  if(checkoutBusy)return;
  if(!user){ openAuth('sign-up'); billingNote('Create your free account first, then choose a plan to pay with Paystack.',true); return; }
  checkoutBusy=true;
  const label=btn?btn.textContent:'';
  if(btn){btn.disabled=true;btn.textContent='Opening Paystack…';}
  billingNote('Opening secure Paystack checkout…');
  try{
    const d=await api('/api/billing/checkout',{provider:'paystack',...body});
    if(d.checkoutUrl){ billingNote((d.testMode?'Paystack test checkout — no real money moves. ':'')+'Redirecting to Paystack…'); location.href=d.checkoutUrl; return; }
    billingNote(d.note||'Paystack checkout is not ready yet. No charge was created.',true);
    if(d.billing&&window.__scale){window.__scale.billing=d.billing;renderScale(window.__scale);billingNote(d.note||'Paystack checkout is not ready yet. No charge was created.',true);}
  }catch(e){ billingNote(e.message||'Paystack checkout failed. No charge was created — tap again to retry.',true); }
  finally{ checkoutBusy=false; if(btn&&btn.isConnected){btn.disabled=false;btn.textContent=label;} }
}
document.addEventListener('click',e=>{
  const planBtn=e.target.closest('[data-plan]');
  if(planBtn&&!planBtn.disabled){ billingCheckout({planId:planBtn.dataset.plan},planBtn); return; }
  const packBtn=e.target.closest('[data-pack]');
  if(packBtn&&!packBtn.disabled){ billingCheckout({packId:packBtn.dataset.pack},packBtn); }
});
async function cancelSubscription(){
  try{ const d=await api('/api/billing/cancel',{});
    billingNote(d.note||'Auto-renewal cancelled.',true);
    if(d.billing&&window.__scale){window.__scale.billing=d.billing;renderScale(window.__scale);}
  }catch(e){billingNote(e.message,true);}
}
async function verifyBillingReturn(){
  const q=new URLSearchParams(location.search);
  const reference=q.get('reference')||q.get('trxref');
  if(!reference||!user)return;
  try{ billingNote('Confirming your Paystack payment…',true);
    const d=await api('/api/billing/verify',{reference});
    if(d.billing&&window.__scale){window.__scale.billing=d.billing;renderScale(window.__scale);}
    billingNote(d.note||'Payment confirmed.',true);
  }catch(e){ billingNote(e.message,true); }
  history.replaceState(null,'',location.pathname);
}

async function toolCall(path,body,outId,render){
  try{const d=await api(path,body); if(d.billing&&window.__scale){window.__scale.billing=d.billing;renderScale(window.__scale);}
    $(outId).innerHTML=render(d); $('scaleNote').textContent='Done · '+(d.charge?Math.abs(d.charge.credits)+' credits used':'');
  }catch(e){$(outId).innerHTML='<p class="hint">'+esc(e.message)+'</p>';}
}
if($('toolImageBtn'))$('toolImageBtn').onclick=()=>toolCall('/api/tools/image',{prompt:$('toolImagePrompt').value},'toolImageOut',d=>`<img class="tool-img" src="${d.url}" alt=""><p class="hint">${esc(d.note)}</p>`);
if($('toolLogoBtn'))$('toolLogoBtn').onclick=()=>toolCall('/api/tools/logo',{brand:$('toolLogoBrand').value},'toolLogoOut',d=>`<img class="tool-logo" src="${d.url}" alt=""><p class="hint">${esc(d.brand)} logo ready — download or use in the visual editor.</p>`);
if($('toolRecreateBtn'))$('toolRecreateBtn').onclick=()=>toolCall('/api/tools/recreate',{memo:$('toolMemo').value,screenshotName:$('toolShotName').value},'toolRecreateOut',d=>`<p class="hint">${esc(d.note)}</p><button class="ghost small" type="button" onclick="document.getElementById('prompt').value=${JSON.stringify('')};document.getElementById('prompt').value=this.dataset.p" data-p="${esc(d.prompt)}">Use as creation prompt</button>`);
if($('toolWaBtn'))$('toolWaBtn').onclick=()=>toolCall('/api/whatsapp/draft',{message:$('toolWaMsg').value},'toolWaOut',d=>`<p><b>${esc(d.status.replace('_',' '))}</b></p><p>${esc(d.draft)}</p><p class="hint">${esc(d.note)}</p>`);

/* ============================================================
   Public demo gating + WhatsApp sample flow.
   Guest: composer/library/editor/WhatsApp demo open; power
   panels previewed behind a lock. Signed-in: everything full.
   ============================================================ */
const LOCKED_PANELS=[
 ['scalePanel','Credits, tools & templates',
  'Image and logo generation, screenshot recreation, templates and credit packs live here. Sign in to spend credits and keep everything in your private workspace.'],
 ['publishPanel','Publish, domain & export',
  'Your demo app stays private. Sign in to publish a public link, connect your own domain and export JSON, HTML or ZIP.'],
 ['paymentsPanel','Get paid by your customers',
  'Connect Paystack so customer money lands in your account, commission taken automatically. Sign in to connect.'],
 ['siteEditor','Visual site editor',
  'Change words, colours, images, pages and products with no code. Sign in to edit and save your site.'],
 ['memoryCard','What GENESIS knows',
  'People, organisations and places carry across your apps. Sign in so your memory is private to you.'],
];
function openAuth(mode){ if(mode)setAuthMode(mode); const m=$('authModal'); if(m){m.hidden=false; const e=$('authEmail'); if(e)e.focus();} }
function applyGating(){
  const guest=!user;
  document.body.classList.toggle('guest',guest);
  document.body.classList.toggle('signed-in',!guest);
  const banner=$('guestBanner'); if(banner)banner.hidden=!guest;
  const sub=$('workspaceSub');
  if(sub)sub.textContent=guest
    ?'Public demo — create a living app now. Sign in to publish, get paid, connect WhatsApp and keep your private workspace.'
    :'Create an app, run it here, and evolve it whenever your needs change.';
  const pill=$('syncPillText');
  if(pill)pill.textContent=guest?'Public demo':'Private workspace';
  LOCKED_PANELS.forEach(([id,title,copy])=>{
    const el=$(id); if(!el)return;
    el.classList.toggle('is-locked',guest);
    let ov=el.querySelector(':scope > .lock-overlay');
    if(guest&&!ov){
      ov=document.createElement('div'); ov.className='lock-overlay';
      ov.innerHTML=`<div class="lock-card"><span class="lock-badge">${ic('lock')}</span>
        <h3>${esc(title)}</h3><p>${esc(copy)}</p>
        <button class="primary" type="button" data-signin-open data-auth-mode="sign-up">Create free account to unlock${ic('arrow','sm')}</button>
        <small>Free to start · No card required · Demo is separate from your private workspace</small></div>`;
      el.appendChild(ov);
    }
    if(!guest&&ov)ov.remove();
  });
  /* Nav lock badges for guests */
  document.querySelectorAll('.side-nav a').forEach(a=>{
    const id=a.dataset.nav;
    if(LOCKED_PANELS.some(([pid])=>pid===id)&&!a.querySelector('.nav-lock')){
      const s=document.createElement('span'); s.className='nav-lock';
      s.innerHTML=ic('lock','sm'); s.title='Unlocks after sign-in'; a.appendChild(s);
    }
  });
  document.querySelectorAll('[data-signin-open]').forEach(b=>b.onclick=()=>openAuth(b.dataset.authMode||'sign-up'));
  const waMode=$('waMode'); if(waMode)waMode.textContent=guest?'Demo':'Signed in';
}
/* Re-run gating whenever auth state changes (sign-in / sign-out). */
const _renderAuth=renderAuth;
renderAuth=function(){ _renderAuth(); applyGating(); };
applyGating();

/* Visual fallback inside the workspace (missing webp -> gradient frame). */
document.querySelectorAll('img[data-visual]').forEach(img=>{
  const fail=()=>{img.classList.add('visual-missing');
    const f=img.closest('.visual-frame'); if(f)f.classList.add('visual-fallback');};
  if(img.complete){if(img.naturalWidth===0)fail();else img.classList.add('visual-loaded');}
  img.addEventListener('error',fail);
  img.addEventListener('load',()=>img.classList.add('visual-loaded'));
});

/* ---------- WhatsApp sample flow ----------
   Tries POST /api/whatsapp/inbound (live agent) first; falls back to
   /api/whatsapp/draft; falls back to a clearly labelled local draft. */
const WA_SAMPLES=[
 ['Order','Hi! Do you have the ankara dress in size 14, and how much is delivery to Lekki?'],
 ['Booking','Hello, I want to book braids for Saturday morning. What times are free?'],
 ['Payment','I am ready to pay for my order. Please send me a payment link.'],
 ['Support','My package has not arrived yet. Can you check where it is?'],
];
function waLocalDraft(message){
  const m=message.toLowerCase();
  if(/book|appointment|slot|braid|salon|reserve/.test(m))return{intent:'Booking',
    draft:'Hello! Saturday morning works — we have 9:00 and 11:30 free for braids. Which suits you? I will hold the slot and send a confirmation once you pick.',
    crm:'Booking held in your CRM · reminder drafted for Friday evening'};
  if(/pay|payment|link|transfer|card/.test(m))return{intent:'Payment link',
    draft:'Perfect — here is your secure payment link: [payment link]. It goes straight to our account, and I will confirm here as soon as it lands.',
    crm:'Payment link attached to the client record · receipt follow-up queued'};
  if(/where|arriv|deliver|track|refund|problem|late/.test(m))return{intent:'Support',
    draft:'So sorry for the wait — let me check on that right now and update you within the hour. Your order is flagged as priority on our side.',
    crm:'Support case opened on the client record · owner follow-up due today'};
  return{intent:'Order',
    draft:'Hi! Yes, the ankara dress is available in size 14. Delivery to Lekki is calculated at checkout — shall I reserve one for you and send the payment link?',
    crm:'New order drafted in your CRM · stock reserved pending your approval'};
}
function waBubble(text,cls,meta){
  const d=document.createElement('div'); d.className='wa-msg '+cls;
  d.innerHTML=esc(text)+(meta?`<small>${esc(meta)}</small>`:'');
  $('waThread').appendChild(d); d.scrollIntoView({behavior:'smooth',block:'nearest'});
  return d;
}
async function waSimulate(message){
  message=(message||'').trim(); if(!message){$('waInput').focus();return;}
  const btn=$('waSend'); btn.disabled=true;
  waBubble(message,'in','Customer · just now');
  $('waResult').innerHTML='';
  const typing=document.createElement('div'); typing.className='wa-typing';
  typing.innerHTML='<i></i><i></i><i></i>'; $('waThread').appendChild(typing);
  let result=null,source='';
  try{
    const d=await api('/api/whatsapp/inbound',{message,channel:'whatsapp',demo:!user});
    result={intent:d.intent||d.type||'WhatsApp message',
      draft:d.draft||d.reply||d.message||d.response||'',
      crm:(typeof d.crm==='string'?d.crm:null)||d.crmAction||d.action||(user?'Conversation logged to your CRM for approval':'Demo draft only — nothing saved to a private CRM'),
      paymentLink:d.paymentLink||d.payment_link||null};
    source=d.status==='setup_required'?'Inbound received · WhatsApp not connected yet — draft preview':'Live inbound agent';
    if(!result.draft)throw new Error('empty draft');
  }catch(e1){
    try{
      const d=await api('/api/whatsapp/draft',{message,demo:!user});
      const local=waLocalDraft(message);
      result={intent:local.intent,draft:d.draft||local.draft,crm:local.crm,paymentLink:null};
      source='Draft endpoint'+(d.note?' · '+d.note:'');
    }catch(e2){
      result={...waLocalDraft(message),paymentLink:null};
      source='Local preview draft — inbound backend not available on this deployment yet';
    }
  }
  typing.remove(); btn.disabled=false;
  waBubble(result.draft,'out','GENESIS draft · waiting for your approval');
  $('waResult').innerHTML=`
    <div class="wa-intent"><span class="wa-chip">${ic('chat','sm')}${esc(result.intent)}</span>
      <span class="wa-chip grey">${esc(source)}</span>
      ${result.paymentLink?`<span class="wa-chip">${ic('link','sm')}Payment link ready</span>`:''}</div>
    <div class="wa-approval"><b>${ic('check-circle')}Approval needed before sending</b>
      <p>${esc(result.crm)}. The reply above is a draft — in your live workspace it waits in
      Approvals until you tap approve, and the client record updates automatically.</p>
      <div class="row"><button class="primary small approve" id="waApprove" type="button">Approve &amp; send</button>
      <button class="ghost small" id="waEdit" type="button">Edit draft</button>
      <button class="ghost small" id="waReject" type="button">Reject</button></div></div>
    <p class="wa-status" id="waStatus" role="status"></p>`;
  $('waApprove').onclick=()=>{
    $('waStatus').className='wa-status ok';
    $('waStatus').textContent=user
      ?'Approved. In your connected workspace this sends on WhatsApp and the CRM follow-up is queued. (Sample flow — nothing was sent from this demo.)'
      :'Approved in the demo — nothing was sent. Sign in and connect your number to send for real.';
    waBubble('Approved by you · ready to send','sys');
  };
  $('waEdit').onclick=()=>{$('waInput').value=result.draft;$('waInput').focus();
    $('waStatus').textContent='Draft loaded into the box — edit it, then simulate again or approve the new version.';};
  $('waReject').onclick=()=>{$('waResult').innerHTML='';
    waBubble('Draft rejected — GENESIS will try a different approach','sys');};
}
if($('waSamples')){
  $('waSamples').innerHTML=WA_SAMPLES.map(([label],i)=>
    `<button type="button" data-wa-sample="${i}">${esc(label)}</button>`).join('');
  document.querySelectorAll('[data-wa-sample]').forEach(b=>b.onclick=()=>{
    document.querySelectorAll('[data-wa-sample]').forEach(x=>x.classList.toggle('active',x===b));
    $('waInput').value=WA_SAMPLES[+b.dataset.waSample][1];
    waSimulate($('waInput').value);
  });
  $('waSend').onclick=()=>waSimulate($('waInput').value);
  $('waInput').addEventListener('keydown',e=>{if(e.key==='Enter')waSimulate($('waInput').value);});
}
/* Keep the demo framing after dashboard re-renders. */
const _renderDashboard=renderDashboard;
renderDashboard=function(){ _renderDashboard();
  if(!user){ const sub=$('workspaceSub');
    if(sub&&!/Public demo/.test(sub.textContent))
      sub.textContent='Public demo · '+sub.textContent.charAt(0).toLowerCase()+sub.textContent.slice(1);
    const pill=$('syncPillText'); if(pill)pill.textContent='Public demo';
  } };
renderDashboard();

/* ---------- 60-second demo walkthrough (animated, captioned, optional voice) ---------- */
const DEMO_SCENES=[
 ['1 · Say what you need','Type or speak one sentence: “A store for my fashion brand with prices and my phone number.” GENESIS builds the whole thing — pages, colours, logo, products.','visuals/hero-business-owner-960.webp'],
 ['2 · Edit without code','Change words, colours, images and pages in the visual editor. Upload your own logo, preview it, tap Save logo — it shows in your nav, footer and browser tab.','visuals/help-onboarding-960.webp'],
 ['3 · Products & stock','Add products, prices and how many you have left. That is your inventory — visitors buy from your shop page and stock counts down.','visuals/crm-customers-960.webp'],
 ['4 · Connect your bank','Pick your bank and type your account number. We show your account name, you confirm, and customer money lands in your account. GENESIS keeps only its commission.','visuals/whatsapp-commerce-960.webp'],
 ['5 · Publish & share','Free is a private taste. Starter ($5/mo) publishes one app; Personal adds your own domain. Paid plans export everything.','visuals/hero-business-owner-960.webp'],
 ['6 · WhatsApp agent','Customers message your WhatsApp, GENESIS drafts the reply from your products and prices, and nothing sends until you tap approve.','visuals/whatsapp-commerce-960.webp'],
 ['7 · Plans & credits','Free: 1 draft, 30 credits once, watermark, no publishing. Starter $5/mo publishes 1 app + bank checkout. Personal adds domain; Pro adds WhatsApp.','visuals/help-onboarding-960.webp'],
];
(function demoPlayer(){
  const stage=$('demoStage'); if(!stage)return;
  let i=0,timer=null,playing=false,voice=false;
  const render=()=>{ const [t,b,img]=DEMO_SCENES[i];
    stage.innerHTML=`<img src="${img}" alt=""><div class="demo-caption"><b>${esc(t)}</b><p>${esc(b)}</p></div>`;
    $('demoChapter').textContent=(i+1)+' / '+DEMO_SCENES.length;
    $('demoBar').style.width=((i+1)/DEMO_SCENES.length*100)+'%';
    document.querySelectorAll('#demoChapters button').forEach((c,j)=>c.classList.toggle('on',j===i));
    if(voice&&playing&&window.speechSynthesis){ speechSynthesis.cancel();
      speechSynthesis.speak(new SpeechSynthesisUtterance(t+'. '+b)); } };
  $('demoChapters').innerHTML=DEMO_SCENES.map((sc,j)=>
    `<button class="chip" type="button" data-demo="${j}">${esc(sc[0])}</button>`).join('');
  document.querySelectorAll('[data-demo]').forEach(c=>c.onclick=()=>{ i=+c.dataset.demo; render(); });
  const stop=()=>{ playing=false; clearInterval(timer); $('demoPlay').textContent='▶ Play demo';
    if(window.speechSynthesis)speechSynthesis.cancel(); };
  $('demoPlay').onclick=()=>{ if(playing){ stop(); return; }
    playing=true; $('demoPlay').textContent='⏸ Pause'; render();
    timer=setInterval(()=>{ if(i>=DEMO_SCENES.length-1){ stop(); i=0; render(); return; } i++; render(); },8000); };
  $('demoVoice').onclick=()=>{ voice=!voice;
    $('demoVoice').textContent=voice?'🔊 Voice on':'🔇 Voice off';
    $('demoVoice').setAttribute('aria-pressed',String(voice)); if(voice&&playing)render(); };
  render();
})();
