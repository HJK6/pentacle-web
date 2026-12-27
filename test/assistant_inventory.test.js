'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isConfiguredAssistant } = require('../renderer/assistant_role');
const { isProtectedAssistantRename } = require('../main/assistant_role_guard');
const { registerTerminalIpc } = require('../main/terminal_adapter');
const { filterSidebarSessions, projectChatStreamSessionsToDesktop } = require('../renderer/sidebar_filter');

const composite = {
  host: 'delta', session_name: 'assistant', stream_id: 'delta:assistant',
  session_kind: 'assistant_composite', provider: 'composite',
  capabilities: { pane: false, terminal: false, assistant_composite_v1: true },
};

test('composite protection uses daemon metadata without a private role alias', () => {
  assert.equal(isConfiguredAssistant(composite, ''), true);
  assert.equal(isConfiguredAssistant({ title: 'Nova', provider: 'composite' }, ''), false);
  assert.equal(isProtectedAssistantRename({ chatStream: { hostMap: { local: 'delta' } } },
    { sessions: [composite] }, 'local', 'assistant'), true);
  assert.equal(isProtectedAssistantRename({}, { sessions: [composite] }, 'other', 'assistant'), false);
});

test('inventory projection retains composite identity and never exposes backend rows', () => {
  const rows = projectChatStreamSessionsToDesktop([
    { ...composite, visibility: 'visible' },
    { ...composite, session_name: 'hidden', session_kind: 'assistant_backend', visibility: 'default' },
    { session_name: 'ordinary', visibility: 'default' },
  ], () => 'local');
  assert.deepEqual(filterSidebarSessions(rows).map(row => row.name), ['assistant', 'ordinary']);
  assert.equal(rows[0].session_kind, 'assistant_composite');
  assert.equal(rows[0].capabilities.terminal, false);
});

test('terminal IPC rejects a composite before looking up a pane', async () => {
  const handlers = new Map();
  let lookups = 0;
  const stop = registerTerminalIpc({ handle: (k, fn) => handlers.set(k, fn), on() {} },
    { chatStream: { hostMap: { local: 'delta' } } }, { snapshot: () => ({ sessions: [composite] }) },
    { execute: async () => { lookups++; throw new Error('unexpected pane lookup'); } });
  await assert.rejects(handlers.get('pty:create')({ sender: { id: 1, isDestroyed: () => false } }, 0, 'assistant'), /chat.only|no terminal/i);
  assert.equal(lookups, 0);
  stop();
});
