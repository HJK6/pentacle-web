'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreadSends } = require('../renderer/next/thread_sends');
const { createThreadOutbox } = require('../renderer/next/thread_outbox');

const built = require('esbuild').buildSync({ entryPoints: [require.resolve('../renderer/src/chat_store_controller.ts')],
  bundle: true, write: false, platform: 'node', format: 'cjs' }).outputFiles[0].text, loaded = { exports: {} };
new Function('module', 'exports', 'require', built)(loaded, loaded.exports, require);
const { ChatStoreController } = loaded.exports;
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
const NAMESPACE = 'a'.repeat(64), THREAD = 'thr-' + '1'.repeat(32);
const A = { stream_id: 'local:a', generation: 'one' }, B = { stream_id: 'local:b', generation: 'two' };

// One browser. Each page has a store of its own; `locks` is shared as between tabs.
function browser() {
  const data = new Map(), held = new Set(); let tail = Promise.resolve();
  const store = { transact(work) { const run = tail.then(() => work({ get: async key => structuredClone(data.get(key)), put: async (key, value) => { data.set(key, structuredClone(value)); } })); tail = run.catch(() => {}); return run; } };
  const locks = { request(name, _options, work) {
    if (held.has(name)) return Promise.resolve(work(null));
    held.add(name); return Promise.resolve(work({ name })).finally(() => held.delete(name)); } };
  const outbox = () => createThreadOutbox({ store, scope: NAMESPACE, clientId: 'web-profile' });
  return { rows: () => outbox().chatSends(THREAD), held,
    page(t, arrived = async () => null) {
      const chat = new ChatStoreController(), answers = [], calls = [];
      t.after(() => chat.dispose());
      chat.applyFrame({ type: 'snapshot', connected: true, events: [], sessions: [A, B].map(row => ({ stream_id: row.stream_id, session_generation: row.generation, provider: 'claude', last_text: 'Before' })) });
      chat.setSendBridge(args => { calls.push(args); return new Promise(resolve => answers.push(resolve)); });
      const sends = createThreadSends({ env: { crypto: globalThis.crypto, navigator: { locks } }, chatStore: chat, arrived,
        place: async () => ({ namespace: NAMESPACE, outbox: outbox() }) });
      const registered = (lead, verify = async () => {}) => ({ verify: Object.assign(verify, { registration: { namespace: NAMESPACE, threadId: THREAD, streamId: lead.stream_id, generation: lead.generation } }) });
      return { chat, sends, answers, calls, registered,
        async send(text) {
          const to = registered(A), stored = await sends.keep(to.verify.registration, { text });
          const id = chat.sendTurn(A.stream_id, text, [], { registered: to, identity: { requestId: stored.request } });
          stored.follow(id); await flush(); return id;
        },
        failed: stream => Object.values(chat.getState().optimisticSends || {}).filter(row => row.stream_id === stream && row.status === 'failed').map(row => row.text) };
    } };
}

test('a message is stored under the number it is sent with, and gone once the daemon has it', async t => {
  const tab = browser(), page = tab.page(t);
  await page.send('Hello');
  const [row] = await tab.rows();
  assert.deepEqual([row.text, row.request], ['Hello', page.calls[0].requestId]);
  page.answers[0]({ ok: true, delivery: 'landed', action_committed: true, provider_queued: true }); await flush();
  assert.deepEqual(await tab.rows(), []); assert.equal(tab.held.size, 0);
});

test('a refused message is on the next page in the chat that leads the thread now, and Retry sends it once', async t => {
  const tab = browser(), page = tab.page(t);
  await page.send('Hello');
  page.answers[0]({ ok: false, code: 'thread_chat_stale', error: 'changed' }); await flush();
  assert.equal((await tab.rows())[0].refused, true);
  const other = tab.page(t); await other.sends.recover(NAMESPACE, THREAD); await flush();
  assert.deepEqual(other.chat.unsentThreadMessages(NAMESPACE, THREAD), [], 'the tab that has the row keeps it');
  tab.held.clear(); // The first page is gone.
  const next = tab.page(t); await next.sends.recover(NAMESPACE, THREAD);
  next.chat.readdressUnsentThreadMessages(next.registered(B)); await flush();
  assert.deepEqual([next.failed(A.stream_id), next.failed(B.stream_id)], [[], ['Hello']]);
  assert.equal(next.chat.getState().sessions.find(row => row.stream_id === B.stream_id).last_text, 'Before');
  const [id] = Object.keys(next.chat.getState().optimisticSends);
  assert.equal(next.chat.retryOptimisticSend(id), true); await flush();
  assert.deepEqual(next.calls.map(call => [call.streamId, call.text, call.expectedChat?.generation]), [[B.stream_id, 'Hello', 'two']]);
  assert.deepEqual((await tab.rows()).map(row => [row.request, row.refused]), [[next.calls[0].requestId, false]], 'the new number is stored');
  next.answers[0]({ ok: true, delivery: 'landed', action_committed: true, provider_queued: true }); await flush();
  assert.deepEqual(await tab.rows(), []);
});

test('a message on its way at a reload goes again under the same number, and is asked for at every reload until then', async t => {
  const tab = browser(), page = tab.page(t), asked = [];
  await page.send('Hello');
  const request = page.calls[0].requestId, missing = async (stream, id) => { asked.push([stream, id]); return false; };
  for (let load = 0; load < 2; load++) {
    tab.held.clear();
    const next = tab.page(t, missing); await next.sends.recover(NAMESPACE, THREAD);
    next.chat.readdressUnsentThreadMessages(next.registered(A)); await flush();
    assert.deepEqual(next.failed(A.stream_id), ['Hello']); assert.equal(next.calls.length, 0);
    if (!load) continue;
    next.chat.retryOptimisticSend(Object.keys(next.chat.getState().optimisticSends)[0]); await flush();
    assert.deepEqual(next.calls.map(call => call.requestId), [request]);
    next.answers[0]({ ok: true, delivery: 'landed', action_committed: true, provider_queued: true }); await flush();
  }
  assert.deepEqual(asked, [[A.stream_id, request], [A.stream_id, request]]); assert.deepEqual(await tab.rows(), []);
});

test('a deleted message does not come back, and one the thread took over has one number', async t => {
  const tab = browser(), page = tab.page(t);
  const id = await page.send('Hello');
  page.answers[0]({ ok: false, code: 'thread_chat_stale', error: 'changed' }); await flush();
  assert.equal(page.sends.rowId(id), (await tab.rows())[0].id);
  page.chat.discardFailedOptimisticSend(id); await flush();
  assert.deepEqual(await tab.rows(), []);
});
