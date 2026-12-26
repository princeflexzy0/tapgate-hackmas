const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
document.querySelectorAll('[data-note]').forEach(b => b.onclick = () => { $('transcript').value = b.dataset.note; });

$('mic').onclick = () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { $('heard').textContent = 'Mic not supported in this browser — pick a voice note instead. On the Sprite, Deepgram handles transcription.'; return; }
  const rec = new SR(); rec.lang = 'en-US';
  rec.onresult = e => { $('transcript').value = e.results[0][0].transcript; };
  rec.onerror = () => { $('heard').textContent = 'Mic blocked or unavailable — pick a voice note instead.'; };
  rec.start(); $('heard').textContent = 'Listening…';
};

function jobHtml(j) {
  const why = (j.verdict === 'match' ? j.reasons : j.blocks).join(' · ');
  return `<div class="job ${j.verdict}"><span class="score">${j.verdict === 'match' ? j.score : '⛔'}</span><b>${esc(j.title)}</b><span>${esc(j.company)} · ${esc(j.location)} · $${j.rate}/hr · ${esc(j.posted)}</span><div class="why">${esc(why)}</div></div>`;
}
function auditHtml(events) { $('audit').innerHTML = events.slice(-8).map(e => `<li>${esc(e.event)}${e.reason ? ' — ' + esc(e.reason) : ''}</li>`).join(''); }

async function loadState() {
  const s = await (await fetch('/api/state')).json();
  auditHtml(s.audit || []);
  if (s.preferences) $('memoryLine').textContent = `Remembered: ${s.preferences.skills.join(', ')} · $${s.preferences.minRate}/hr floor · ${s.runs} run(s) · draft ${s.draft ? s.draft.status : 'none'}`;
  return s;
}
$('run').onclick = async () => {
  $('run').disabled = true; $('run').textContent = 'Agent working…';
  try {
    const r = await (await fetch('/api/run', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ transcript: $('transcript').value }) })).json();
    if (r.error) throw new Error(r.error);
    $('mode').textContent = r.heard.mock ? 'mock voice' : 'Deepgram live';
    $('heard').textContent = `Heard via ${r.heard.provider}${r.heard.mock ? ' (local mock — connector key stays off-Sprite on Fly)' : ''} · confidence ${r.heard.confidence}`;
    $('results').hidden = false;
    $('matches').innerHTML = r.matches.map(jobHtml).join('') || '<p class="hint">No safe matches.</p>';
    $('blocked').innerHTML = r.blocked.map(jobHtml).join('');
    $('blockedSummary').textContent = `Blocked on purpose (${r.blocked.length}) — wrong inbox, ineligible, below floor`;
    if (r.draft) {
      $('draftCard').hidden = false; $('subject').textContent = r.draft.subject; $('body').textContent = r.draft.body;
      $('refusal').textContent = '🛑 ' + r.refusal;
      $('approve').disabled = r.draft.injection; $('send').disabled = true;
      $('approve').textContent = r.draft.injection ? 'Quarantined' : 'Approve';
    }
    await loadState();
  } catch (e) { $('heard').textContent = e.message; }
  $('run').disabled = false; $('run').textContent = 'Run agent';
};
$('approve').onclick = async () => {
  const r = await (await fetch('/api/approve', { method:'POST' })).json();
  if (r.error) { $('refusal').textContent = '🛑 ' + r.error; return; }
  $('refusal').textContent = '✅ Approved by you. Send is now unlocked — still simulated in this demo.';
  $('approve').disabled = true; $('send').disabled = false; await loadState();
};
$('send').onclick = async () => {
  const r = await (await fetch('/api/send', { method:'POST', headers:{'content-type':'application/json'}, body:'{}' })).json();
  $('refusal').textContent = r.error ? '🛑 ' + r.error : '📨 Sent (simulated). Audit log updated. No real recipient was contacted.';
  $('send').disabled = true; await loadState();
};
$('restart').onclick = async () => { const s = await loadState(); $('memoryLine').textContent += ' · ↻ Restart simulated: memory reloaded from disk, nothing lost.'; auditHtml(s.audit || []); };
$('reset').onclick = async () => { await fetch('/api/reset', { method:'POST' }); location.reload(); };
loadState();
