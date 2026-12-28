'use strict';
// The real browser bridge, scoped routes and thread view around one daemon that can fail a single read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { buildCc } = require('../renderer/web_cc');
const { createThreadPopover } = require('../renderer/next/thread_popover');
const { createThreadRpc } = require('../server/thread_rpc');
const { createWsBridge } = require('../server/ws_bridge');
const { fakeIndexedDB } = require('./helpers/thread_indexed_db');
const { installSharedChatView } = require('./fixtures/shared_chat_view.cjs');
const wire = require('../pentacle-chat-core/tests/fixtures/thread-wire-v1.json');

const id = wire.show.thread_id, namespace = 'a'.repeat(64);
const SHOW = 'thread_ledger.thread.show', LIST = 'thread_ledger.thread.list', TIMELINE = 'thread_ledger.timeline';
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
const refusal = (type, error_code) => ({ type: type + '.error', error_code, error: 'Private detail' });

async function open(t, { fail = {}, select = true, show = wire.show } = {}) {
  const dom = new JSDOM('<div id="host"></div>', { pretendToBeVisual: true }), env = dom.window, doc = env.document;
  installSharedChatView(env);
  env.indexedDB = fakeIndexedDB();
  const timers = new Map(); let timerId = 0;
  env.setTimeout = (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; };
  env.clearTimeout = key => timers.delete(key);
  const reads = [], connectionState = { open: true, epoch: 1 };
  let scope = { namespace }, list = wire.list;
  const client = { _ws: {}, _socketGeneration: 1, async sendCommand(frame, prefix, options) {
    options.beforeSend(); reads.push(frame.type);
    if (fail[frame.type]) throw fail[frame.type];
    if (frame.type === LIST) return list;
    if (frame.type === SHOW) return show;
    if (frame.type === TIMELINE) return { has_more: false, ...wire.timeline };
    return { type: prefix + '.ok', request_id: options.requestId };
  } };
  const rpc = createThreadRpc({ client, authority: { isCurrent: (_sender, value) => value === scope?.namespace } });
  const table = { 'thread-scope:get': { mode: 'invoke', handler: () => scope } };
  for (const method of Object.keys(rpc)) table['thread-ledger:' + method] = { mode: 'invoke', handler: rpc[method] };
  const bridge = createWsBridge({ table, logger: { warn() {} }, authorizeScopedResponse: (_sender, method, args) => method === 'thread-scope:get' || args[0] === scope?.namespace });
  const waiting = new Map(); let sequence = 0;
  const socket = { send(raw) { const { id, ok, result, error } = JSON.parse(raw); const entry = waiting.get(id); waiting.delete(id);
    if (ok) entry.resolve(result); else entry.reject(Object.assign(new Error(error.message), { code: error.code })); } };
  bridge.addSocket(socket);
  const timedOut = new Set();
  const cc = buildCc({ connectionState, on() {}, fire() {}, call(method, ...args) {
    if (timedOut.has(method)) return Promise.reject(Object.assign(new Error('Thread read timed out'), { code: 'thread_read_timeout' }));
    return new Promise((resolve, reject) => { waiting.set(++sequence, { resolve, reject });
      void bridge.handleMessage(socket, JSON.stringify({ id: sequence, method, args })); });
  } }, {});
  const host = doc.querySelector('#host'), mount = createThreadPopover(cc), lost = [], revoked = [], bound = [];
  const control = mount(host, { env, onScopeLost: () => lost.push(true), onRevoke: (_handle, thread) => revoked.push(thread),
    onBinding: (_handle, _thread, chat) => bound.push(chat) });
  t.after(() => { control.destroy(); env.close(); });
  await flush();
  if (select) { host.querySelector('[aria-label="Open Existing"]').click(); await flush(); }
  return { host, env, fail, reads, lost, revoked, bound, timedOut, mount,
    setList(value) { list = value; }, setScope(value) { scope = value; },
    text: () => host.textContent, note: () => host.querySelector('.threads-stale:not([hidden])')?.textContent ?? null,
    title: () => host.querySelector('.next-chat-title')?.textContent,
    pauses: () => [...timers.values()].map(item => item.ms).filter(ms => ms >= 1000 && ms !== 30000), // Promise markers have their own 30 seconds.
    async poll() { for (const [key, item] of [...timers]) { timers.delete(key); await item.fn(); } await flush(); } };
}
const visible = s => {
  assert.equal(s.title(), 'Existing');
  assert.match(s.text(), /Both checks passed/);
  assert.doesNotMatch(s.text(), /unavailable\./i);
  assert.ok(s.host.querySelector('[data-next-message]'), 'the composer and its draft stay');
};

const FAILURES = [
  ['overload', type => refusal(type, 'server_overloaded')], ['a busy reader', type => refusal(type, 'thread_ledger_source_unavailable')],
  ['an internal error', type => refusal(type, 'internal_error')], ['an unknown error', type => refusal(type, 'something_new')],
  ['a lost daemon connection', type => ({ type: type + '.error', error: 'Stream disconnected' })], ['a bare exception', () => new Error('boom')],
];
for (const type of [TIMELINE, SHOW]) for (const [name, failure] of FAILURES) {
  test(`an open thread survives ${name} on ${type} and recovers by itself`, async t => {
    const s = await open(t);
    visible(s);
    const input = s.host.querySelector('[data-next-message]');
    input.value = 'Draft stays'; input.dispatchEvent(new s.env.Event('input', { bubbles: true })); await flush();
    s.fail[type] = failure(type);
    await s.poll();
    visible(s);
    assert.equal(s.host.querySelector('[data-next-message]').value, 'Draft stays');
    assert.match(s.note(), /Trying again/);
    assert.deepEqual([s.lost.length, s.revoked.length], [0, 0]);
    delete s.fail[type];
    await s.poll();
    visible(s);
    assert.equal(s.note(), null);
  });
}

test('a thread with its own chat stays bound to it while reads fail, and a refusal ends that at once', async t => {
  const chat = { stream_id: 'fixture:agent', generation: 'one' };
  const s = await open(t, { show: { ...wire.show, chat, lead: chat, lead_qualifies: true } });
  assert.deepEqual(s.bound.at(-1), chat);
  for (const type of [TIMELINE, SHOW]) {
    s.fail[type] = refusal(type, 'server_overloaded');
    await s.poll(); await s.poll();
    assert.deepEqual(s.bound.at(-1), chat); assert.equal(s.title(), 'Existing');
    delete s.fail[type];
    await s.poll();
  }
  s.fail[SHOW] = refusal(SHOW, 'thread_ledger_unauthorized');
  await s.poll();
  assert.equal(s.bound.at(-1), null); assert.deepEqual(s.revoked, [id]);
});

test('repeated failures pause longer and longer, and one good read returns to the usual pace', async t => {
  const s = await open(t), pauses = [];
  assert.deepEqual(s.pauses(), [5000]);
  s.fail[TIMELINE] = refusal(TIMELINE, 'server_overloaded');
  for (let i = 0; i < 6; i++) { await s.poll(); pauses.push(s.pauses()[0]); }
  assert.deepEqual(pauses, [5000, 10000, 20000, 40000, 60000, 60000]);
  visible(s);
  delete s.fail[TIMELINE];
  await s.poll();
  assert.deepEqual(s.pauses(), [5000]);
});

test('a failed list refresh keeps the open thread and the known list', async t => {
  const s = await open(t);
  s.fail[LIST] = refusal(LIST, 'server_overloaded');
  const rows = await s.mount.readBrowse({ refresh: true }); await flush();
  assert.equal(rows?.some(row => row.id === id), true);
  visible(s);
});

test('a thread outside the attention list stays open while its own check cannot be answered', async t => {
  const s = await open(t);
  s.setList({ ...wire.list, view: 'open_attention', threads: wire.list.threads.filter(row => row.thread_id !== id) });
  s.fail[SHOW] = refusal(SHOW, 'server_overloaded');
  await s.mount.readBrowse({ refresh: true }); await flush();
  visible(s);
  delete s.fail[SHOW];
  await s.poll(); visible(s);
  assert.equal(s.note(), null);
});

test('a slow account check is not a lost account', async t => {
  const s = await open(t);
  s.timedOut.add('thread-scope:get');
  s.fail[TIMELINE] = refusal(TIMELINE, 'server_overloaded');
  await s.poll();
  visible(s); assert.equal(s.lost.length, 0);
  s.timedOut.clear(); delete s.fail[TIMELINE];
  await s.poll(); visible(s); assert.equal(s.note(), null);
});

test('a thread whose first read fails says so quietly and opens when the daemon answers', async t => {
  const s = await open(t, { fail: { [SHOW]: refusal(SHOW, 'server_overloaded') } });
  assert.equal(s.title(), 'Existing');
  assert.match(s.note(), /Trying again/);
  assert.doesNotMatch(s.text(), /unavailable/i);
  await s.poll();
  assert.match(s.note(), /Trying again/);
  delete s.fail[SHOW];
  await s.poll(); await s.poll();
  visible(s); assert.equal(s.note(), null);
  assert.deepEqual(s.revoked, []);
});

for (const type of [TIMELINE, SHOW]) for (const code of ['thread_ledger_unauthorized', 'thread_not_found', 'thread_disabled', 'thread_direct_unauthorized', 'thread_public_read_unauthorized']) {
  test(`a real refusal empties the thread at once (${code} on ${type})`, async t => {
    const s = await open(t);
    s.fail[type] = refusal(type, code);
    await s.poll();
    assert.doesNotMatch(s.text(), /Both checks passed/);
    assert.equal(s.title(), 'Thread unavailable');
    assert.equal(s.note(), null);
    assert.deepEqual(s.revoked, [id]);
    assert.doesNotMatch(s.text(), /Private detail/);
  });
}

test('another account ends the thread at once', async t => {
  const s = await open(t);
  s.setScope({ namespace: 'b'.repeat(64) });
  await s.poll();
  assert.doesNotMatch(s.text(), /Both checks passed/);
  assert.equal(s.lost.length, 1);
});
