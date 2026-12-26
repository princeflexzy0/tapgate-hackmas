'use strict';
const fs = require('node:fs');
const path = require('node:path');
/**
 * File-backed memory. On a Sprite this file lives on the persistent volume,
 * so preferences, drafts and the audit log survive a restart. Writes are
 * atomic (tmp + rename) so a crash mid-write cannot corrupt memory.
 */
const DEFAULT_STATE = () => ({ profile: null, preferences: null, draft: null, audit: [], runs: 0, genesis: { apps: [], activeId: null } });
function createMemory(file = path.join(__dirname, '..', 'data', 'state.json')) {
  function load() {
    try { return { ...DEFAULT_STATE(), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; }
    catch { return DEFAULT_STATE(); }
  }
  function save(state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
    return state;
  }
  function update(fn) { const s = load(); fn(s); return save(s); }
  function reset() { return save(DEFAULT_STATE()); }
  return { load, save, update, reset, file };
}
module.exports = { createMemory, DEFAULT_STATE };
