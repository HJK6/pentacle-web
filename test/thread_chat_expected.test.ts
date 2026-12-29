// A message written in a thread names the agent it was written to, all the way to the wire.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatStoreController } from '../renderer/src/chat_store_controller';
// @ts-ignore JavaScript modules
import { createCcHandlers, createCollector } from '../main/cc_handlers';
// @ts-ignore
import client from '../main/chat_stream_client';
// @ts-ignore
import { registeredSendGuard } from '../renderer/next/thread_chat';
// @ts-ignore
import { createVoiceTake } from '../renderer/web_voice';

const flush = () => new Promise(resolve => setImmediate(resolve));
const STREAM = 'fixture:lead';
const EXPECTED = { thread_id: 'thr-one', generation: 'first' };

function guard(refuse = () => false) {
  const { registration } = registeredSendGuard({ cc: {}, namespace: 'n', threadId: 'thr-one', streamId: STREAM, generation: 'first' });
  return Object.assign(async () => { if (refuse()) throw new Error('Not sent'); }, { registration });
}

function controller(t: any, answer: () => any = () => ({ ok: false, error: 'backend_busy' })) {
  const store = new ChatStoreController(); const calls: any[] = [];
  t.after(() => store.dispose());
  store.applyFrame({ type: 'snapshot', sessions: [{ stream_id: STREAM, host: 'fixture', session_name: 'lead', provider: 'claude', session_generation: 'first' }], events: [] });
  store.setSendBridge(async payload => { calls.push(payload); return answer(); });
  return { store, calls };
}

test('a thread message carries its registration, unchanged by Retry after a new agent took over', async t => {
  const { store, calls } = controller(t);
  const id = store.sendTurn(STREAM, 'For the first agent', [], { registered: { verify: guard() } });
  await flush();
  store.applyFrame({ type: 'snapshot', sessions: [{ stream_id: STREAM, host: 'fixture', session_name: 'lead', provider: 'claude', session_generation: 'second' }], events: [] });
  assert.equal(store.retryOptimisticSend(id), true);
  await flush();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.expectedChat), [EXPECTED, EXPECTED]);
});

test('the page repeats an interrupted thread message with the same registration', async t => {
  const lost = Object.assign(new Error('pentacle web host connection lost'), { code: 'pentacle_web_host_connection_lost', webEpoch: 1 });
  let attempts = 0;
  const { store, calls } = controller(t, () => { if (!attempts++) throw lost; return { ok: true, delivery: 'landed' }; });
  store.sendTurn(STREAM, 'Once only', [], { registered: { verify: guard() } });
  await flush();
  store.webHostDisconnected(1); store.webHostReady(2);
  await flush(); await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].requestId, calls[1].requestId);
  assert.deepEqual(calls.map(call => call.expectedChat), [EXPECTED, EXPECTED]);
});

test('ordinary messages and replies from the assistant chat carry no registration', async t => {
  const { store, calls } = controller(t);
  store.sendTurn(STREAM, 'Ordinary');
  store.sendTurn(STREAM, 'Reply', [], { reply_to_message_id: 'm1', registered: { verify: async () => {}, waits: true } });
  await flush();
  assert.equal(calls.length, 2);
  for (const call of calls) assert.equal(Object.hasOwn(call, 'expectedChat'), false);
});

test('a refusal by the daemon keeps the message for Retry and says that it was not sent', async t => {
  const { store } = controller(t, () => ({ ok: false, code: 'thread_chat_stale', error: 'The registered Chat assignment changed' }));
  const id = store.sendTurn(STREAM, 'Keep these words', [{ key: 'a'.repeat(64), mime: 'image/png' } as any],
    { registered: { verify: guard() } });
  await flush();
  const send = store.getState().optimisticSends![id];
  assert.equal(send.status, 'failed');
  assert.equal(send.text, 'Keep these words');
  assert.equal(send.attachments!.length, 1);
  assert.equal(send.failure_reason, 'Not sent');
});

const unsent = (store: any) => store.unsentThreadMessages('n', 'thr-one').map((item: any) => item.text);
const stale = { ok: false, code: 'thread_chat_stale', error: 'The registered Chat assignment changed' };

test('a refused thread message waits for its thread, also when the chat of its agent is gone', async t => {
  const { store } = controller(t, () => stale);
  const picture = { key: 'a'.repeat(64), mime: 'image/png' } as any;
  const id = store.sendTurn(STREAM, 'Keep these words', [picture], { registered: { verify: guard() } });
  await flush();
  assert.deepEqual(unsent(store), ['Keep these words']);
  // Another account and another thread get nothing.
  assert.deepEqual(store.unsentThreadMessages('other', 'thr-one'), []);
  assert.deepEqual(store.unsentThreadMessages('n', 'thr-two'), []);
  store.applyFrame({ type: 'snapshot', sessions: [{ stream_id: 'fixture:next', host: 'fixture', session_name: 'next', provider: 'claude' }], events: [] });
  assert.deepEqual(store.unsentThreadMessages('n', 'thr-one')[0].attachments, [picture]);
  store.dropUnsentThreadMessage(id);
  assert.deepEqual(unsent(store), []);
  assert.equal(store.getState().optimisticSends?.[id], undefined);
});

test('a thread message that may have arrived never counts as unsent', async t => {
  const lost = Object.assign(new Error('pentacle web host connection lost'), { code: 'pentacle_web_host_connection_lost', webEpoch: 1 });
  let attempts = 0;
  const again = controller(t, () => { if (!attempts++) throw lost; return stale; });
  again.store.sendTurn(STREAM, 'Once only', [], { registered: { verify: guard() } });
  await flush();
  again.store.webHostDisconnected(1); again.store.webHostReady(2);
  await flush(); await flush();
  assert.equal(again.calls.length, 2);
  assert.deepEqual(unsent(again.store), []);
  // An error without a proof, then a refusal of the next try.
  let refusal: any = { ok: false, error: 'backend_busy' };
  const unclear = controller(t, () => refusal);
  const id = unclear.store.sendTurn(STREAM, 'Unclear', [], { registered: { verify: guard() } });
  await flush();
  refusal = stale;
  unclear.store.retryOptimisticSend(id);
  await flush();
  assert.equal(unclear.store.getState().optimisticSends![id].status, 'failed');
  assert.deepEqual(unsent(unclear.store), []);
});

for (const [name, refusal] of Object.entries({
  'the service says so': { type: 'send.error', error_code: 'host_offline', error: 'The computer is offline: connection closed', phase: 'not_started' },
  'a result says so': { type: 'send.result', delivery: 'not_landed', reason: 'pool_at_cap' },
  'nobody says so': { type: 'send.error', error_code: 'receipt_lost', error: 'The receipt was lost' },
})) for (const gone of [false, true])
  test(`any refusal before input returns the words when ${name} (agent gone ${gone})`, async t => {
    // The real host handler; only the service's answer is made up.
    const collector = createCollector(); let answer: (() => void) | undefined;
    createCcHandlers({ CONFIG: { chatStream: {} }, harness: true, chatStreamClient: { sendMessage: () => new Promise((resolve, reject) => {
      answer = () => refusal.type === 'send.error' ? reject({ ...refusal }) : resolve({ ...refusal });
    }) } }).register(collector);
    const store = new ChatStoreController();
    t.after(() => store.dispose());
    store.applyFrame({ type: 'snapshot', sessions: [{ stream_id: STREAM, host: 'fixture', session_name: 'lead', provider: 'claude', session_generation: 'first' }], events: [] });
    store.setSendBridge(async ({ text, requestId, optimisticId }) => collector.table['chat-stream:send'].handler({}, 'fixture', 'lead', text, requestId, optimisticId, []));
    store.sendTurn(STREAM, 'Keep these words', [], { registered: { verify: guard() } });
    await flush();
    if (gone) store.applyFrame({ type: 'snapshot', sessions: [{ stream_id: 'fixture:next', host: 'fixture', session_name: 'next', provider: 'claude' }], events: [] });
    answer!();
    await flush();
    assert.deepEqual(unsent(store), name === 'nobody says so' ? [] : ['Keep these words']);
  });

for (const gone of [false, true])
  test(`a message whose agent changed before the write waits for its thread (agent gone ${gone})`, async t => {
    const { store, calls } = controller(t, () => stale);
    let answer: (() => void) | undefined;
    const held = Object.assign(() => new Promise<void>((_, reject) => { answer = () => reject(new Error('Not sent')); }), { registration: guard().registration });
    store.sendTurn(STREAM, 'Keep these words', [], { registered: { verify: held } });
    await flush();
    if (gone) store.applyFrame({ type: 'snapshot', sessions: [{ stream_id: 'fixture:next', host: 'fixture', session_name: 'next', provider: 'claude' }], events: [] });
    answer!(); await flush();
    assert.equal(calls.length, 0);
    assert.deepEqual(unsent(store), ['Keep these words']);
  });

test('Retry sends an unsent message to the session its agent has now', async t => {
  let answer: any = stale;
  const { store, calls } = controller(t, () => answer);
  const id = store.sendTurn(STREAM, 'Keep these words', [], { registered: { verify: guard() } });
  await flush();
  const { registration } = registeredSendGuard({ cc: {}, namespace: 'n', threadId: 'thr-one', streamId: STREAM, generation: 'second' });
  store.readdressUnsentThreadMessages({ verify: Object.assign(async () => {}, { registration }) });
  answer = { ok: true, delivery: 'landed' };
  assert.equal(store.retryOptimisticSend(id), true);
  await flush();
  assert.deepEqual(calls.map(call => call.expectedChat.generation), ['first', 'second']);
  assert.deepEqual(unsent(store), []);
});

test('a retried message is no longer unsent', async t => {
  let answer: any = stale;
  const { store } = controller(t, () => answer);
  const id = store.sendTurn(STREAM, 'Second try', [], { registered: { verify: guard() } });
  await flush();
  answer = new Promise(() => {});
  store.retryOptimisticSend(id);
  assert.deepEqual(unsent(store), []);
  await flush();
  assert.deepEqual(unsent(store), []);
});

// The real entry, handler and client; only the socket is replaced.
test('the registration reaches the wire for a session and never for the assistant', async t => {
  const sent: any[] = [];
  const sessions = [{ stream_id: STREAM, host: 'fixture', session_name: 'lead' },
    { stream_id: 'fixture:assistant', host: 'fixture', session_name: 'assistant', session_kind: 'assistant_composite' }];
  client.connected = true; client._isAlive = true; client._sessions = sessions;
  client._ws = { readyState: 1, ping() {}, send(raw: string) {
    const payload = JSON.parse(raw); sent.push(payload);
    const pending = client._pending.get(payload.request_id); client._pending.delete(payload.request_id);
    pending.resolve({ type: 'send.result', request_id: payload.request_id, delivery: 'landed' });
  } };
  const collector = createCollector();
  createCcHandlers({ CONFIG: { chatStream: {} }, chatStreamClient: client, harness: true }).register(collector);
  const browser = globalThis as any;
  browser.cc = { chatSendCorrelated: (...args: any[]) => collector.table['chat-stream:send'].handler({}, ...args), chatSendReceipt: async () => ({}) };
  await import('../renderer/src/chat_core_entry');
  const store = browser.PentacleChatStore as ChatStoreController;
  t.after(() => { store.dispose(); delete browser.cc; client._ws = null; client.destroy(); });
  store.applyFrame({ type: 'snapshot', sessions, events: [] });
  store.sendTurn(STREAM, 'In the thread', [], { registered: { verify: guard() } });
  store.sendTurn(STREAM, 'Ordinary');
  store.sendTurn('fixture:assistant', 'To the desk', [], { registered: { verify: guard() } });
  await flush(); await flush();
  const messages = sent.filter(payload => payload.type === 'send');
  assert.equal(messages.length, 3);
  for (const payload of messages) {
    if (payload.text === 'In the thread') assert.deepEqual(payload.expected_chat, EXPECTED);
    else assert.equal(Object.hasOwn(payload, 'expected_chat'), false);
  }
});

test('a voice take commits with the registration of the tap', async () => {
  let unit: any;
  const io = { origin: () => ({ generation: 'first', composite: false }), sleep: async () => {},
    commit: async (value: any) => { unit = value; return { ok: true, server_send: true }; },
    upload: async () => ({ ok: true, blob_sha: 'a'.repeat(64) }), outcome: async () => ({ ok: true, state: 'committed' }) };
  const take = { streamId: STREAM, blob: new Blob(['audio'], { type: 'audio/wav' }), durationS: 2, id: '0d5e8c52-6a0e-4f0e-9a43-2b1f5d0c7e11' };
  await createVoiceTake({ ...take, expectedChat: EXPECTED }, io).run();
  assert.deepEqual(unit.send_mandate.expected_chat, EXPECTED);
  await createVoiceTake(take, io).run();
  assert.equal(Object.hasOwn(unit.send_mandate, 'expected_chat'), false);
});
