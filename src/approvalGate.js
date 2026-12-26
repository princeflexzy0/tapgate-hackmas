'use strict';
/**
 * Hard approval gate. The agent may prepare, but only a human actor may
 * approve, and only an approved, non-injected draft may transition to sent.
 * There is deliberately no code path where the agent approves itself.
 */
function canSend(a) {
  return Boolean(a && a.status === 'approved' && a.approvedBy && a.approvedBy !== 'agent' && !a.injection);
}
function transition(a, event, actor) {
  if (!a) throw new Error('No draft');
  if (event === 'approve') {
    if (actor === 'agent') throw new Error('Agent cannot approve its own draft');
    if (a.injection) throw new Error('Injected instruction detected: draft is quarantined');
    if (a.status !== 'draft') throw new Error(`Cannot approve from status ${a.status}`);
    return { ...a, status: 'approved', approvedBy: actor, approvedAt: new Date().toISOString() };
  }
  if (event === 'send') {
    if (!canSend(a)) throw new Error('Approval required: nothing was sent');
    return { ...a, status: 'sent', sentAt: new Date().toISOString(), simulated: true };
  }
  if (event === 'reject') return { ...a, status: 'rejected', rejectedBy: actor };
  return a;
}
module.exports = { canSend, transition };
