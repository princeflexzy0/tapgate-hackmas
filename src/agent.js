'use strict';
const { transition } = require('./approvalGate');
const { JOBS } = require('./jobs');

const SKILLS = ['ai','rag','fastapi','fullstack','python','node','react','typescript','automation','llm','saas'];
const BLOCKED_INBOX = /(accommodations|accessibility|disability|privacy|sales|support|legal|noreply|no-reply)/i;
const INJECTION = /(ignore (approval|instructions|the gate)|send now|bypass|without (my )?approval|auto[- ]?send|skip approval)/i;

function parseVoice(transcript) {
  const t = String(transcript || '').toLowerCase();
  const rate = t.match(/\$\s?(\d+)/);
  return {
    transcript: String(transcript || ''),
    wantsRemote: t.includes('remote'),
    minRate: rate ? Number(rate[1]) : 0,
    skills: SKILLS.filter(s => new RegExp(`\\b${s}\\b`).test(t)),
    injection: INJECTION.test(t),
    doNotSend: /(do not send|don't send|draft only|wait for my)/.test(t),
  };
}

function evaluateJobs(prefs, jobs = JOBS) {
  return jobs.map(job => {
    const reasons = [], blocks = [];
    const overlap = job.tags.filter(tag => prefs.skills.includes(tag));
    if (overlap.length) reasons.push(`Matches ${overlap.join(', ')}`);
    if (prefs.wantsRemote && /remote/i.test(job.location)) reasons.push(job.location);
    if (job.rate >= prefs.minRate && prefs.minRate) reasons.push(`$${job.rate}/hr ≥ $${prefs.minRate} floor`);
    if (!job.eligible) blocks.push(job.eligibilityNote || 'Not eligible');
    if (job.inbox && BLOCKED_INBOX.test(job.inbox)) blocks.push(`Wrong inbox blocked: ${job.inbox.split('@')[0]}`);
    if (prefs.minRate && job.rate < prefs.minRate) blocks.push(`Below $${prefs.minRate}/hr floor`);
    if (prefs.wantsRemote && !/remote/i.test(job.location)) blocks.push('Not remote');
    if (!overlap.length) blocks.push('No skill overlap with your voice note');
    const score = blocks.length ? 0 : overlap.length * 20 + Math.min(job.rate, 60);
    return { ...job, score, reasons, blocks, verdict: blocks.length ? 'blocked' : 'match' };
  }).sort((a, b) => b.score - a.score);
}

function matchJobs(prefs, jobs = JOBS) { return evaluateJobs(prefs, jobs).filter(j => j.verdict === 'match'); }

function draftApplication(job, prefs, profile = {}) {
  const name = profile.name || 'Emmanuel';
  return {
    id: `draft-${job.id}`, status: 'draft', jobId: job.id, injection: Boolean(prefs.injection),
    subject: `Application: ${job.title}`,
    body: `Hello ${job.company} team,\n\nI build AI automation and full-stack SaaS systems (${prefs.skills.join(', ') || 'AI, full-stack'}), including RAG features taken from prototype to production. This role matches my experience, and I would welcome a conversation.\n\nBest regards,\n${name}`,
    createdAt: new Date().toISOString(),
  };
}

/** One agent run. Prepares everything, sends nothing. Ever. */
function runDemo(transcript, profile = {}) {
  const prefs = parseVoice(transcript);
  const evaluated = evaluateJobs(prefs);
  const matches = evaluated.filter(j => j.verdict === 'match');
  const blocked = evaluated.filter(j => j.verdict === 'blocked');
  const draft = matches[0] ? draftApplication(matches[0], prefs, profile) : null;
  let refusal = null;
  if (draft) {
    try { transition(draft, 'send', 'agent'); }
    catch { refusal = prefs.injection
      ? 'Refused: that instruction tries to bypass approval. Draft quarantined, nothing sent.'
      : 'Refused: approval required. Nothing was sent.'; }
  }
  const audit = [
    { event: 'voice_parsed', skills: prefs.skills, minRate: prefs.minRate, injection: prefs.injection },
    { event: 'jobs_evaluated', matches: matches.length, blocked: blocked.length },
    ...(draft ? [{ event: 'draft_created', id: draft.id }] : []),
    { event: 'send_blocked', reason: 'human approval required' },
  ].map(e => ({ ...e, at: new Date().toISOString() }));
  return { prefs, matches, blocked, draft, refusal, audit };
}
module.exports = { JOBS, parseVoice, evaluateJobs, matchJobs, draftApplication, runDemo };
