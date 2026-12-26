const test = require('node:test'); const assert = require('node:assert');
const { canSend, transition } = require('../src/approvalGate');
test('gate: draft cannot send, approved can, injected never', () => {
  assert.equal(canSend({ status: 'draft' }), false);
  assert.throws(() => transition({ status: 'draft' }, 'send', 'princeflexzy'));
  const ok = transition({ status: 'draft' }, 'approve', 'princeflexzy');
  assert.equal(canSend(ok), true);
  assert.equal(canSend({ status: 'approved', approvedBy: 'princeflexzy', injection: true }), false);
  assert.equal(canSend({ status: 'approved', approvedBy: 'agent' }), false);
});
