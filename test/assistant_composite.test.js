'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocketServer } = require('ws');
const { isConfiguredAssistant } = require('../renderer/assistant_role');
const { isProtectedAssistantRename } = require('../main/assistant_role_guard');
const { registerTerminalIpc } = require('../main/terminal_adapter');
const clientSingleton = require('../main/chat_stream_client');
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

test('client advertises composite support and preserves explicit reply binding', async () => {
  const client = new clientSingleton.constructor();
  client._cfg = { features: { chatUi: true } };
  assert.equal(client._helloPayload({}, { kind: 'v1' }).capabilities?.assistant_composite_v1, true);
  client.noteInteraction = () => {};
  client.sendCommand = async (payload) => payload;
  const payload = await client.sendMessage({ host: 'delta', sessionName: 'assistant', text: 'Yes',
    replyToMessageId: 'message-1', replyToQuestionId: 'question-2' });
  assert.equal(payload.reply_to_message_id, 'message-1');
  assert.equal(payload.reply_to_question_id, 'question-2');
});

test('cached desktop snapshots preserve the negotiated capability for reloads', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(resolve => server.once('listening', resolve));
  const client = new clientSingleton.constructor();
  t.after(async () => {
    client.destroy();
    for (const socket of server.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve));
  });
  server.on('connection', socket => {
    socket.send(JSON.stringify({ type: 'welcome' }));
    socket.on('message', data => {
      const hello = JSON.parse(data.toString());
      if (hello.type !== 'hello') return;
      const supported = hello.capabilities?.assistant_composite_v1 === true;
      socket.send(JSON.stringify({
        type: 'snapshot', sessions: supported ? [composite] : [], events: [],
        capabilities: { assistant_composite_v1: supported },
      }));
    });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture handshake timed out')), 3000);
    client.init({ chatStream: {
      url: `ws://127.0.0.1:${server.address().port}`, token: 'test-only',
    } }, frame => { if (frame.type === 'snapshot') { clearTimeout(timer); resolve(); } });
  });
  assert.equal(client.snapshot().capabilities?.assistant_composite_v1, true);
  assert.equal(client.snapshot().sessions[0]?.stream_id, composite.stream_id);
});
