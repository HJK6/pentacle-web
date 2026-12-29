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

async function open(t, { fail = {}, select = true, show = wire.show, threads, slow = false, initialList = wire.list, options = {} } = {}) {
  const dom = new JSDOM('<div id="host"></div>', { pretendToBeVisual: true }), env = dom.window, doc = env.document;
  installSharedChatView(env);
  env.indexedDB = fakeIndexedDB();
  const timers = new Map(); let timerId = 0;
  env.setTimeout = (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; };
  env.clearTimeout = key => timers.delete(key);
  const reads = [], connectionState = { open: true, epoch: 1 };
  let scope = { namespace }, list = initialList;
  let held = null;
  if (threads) list = { ...list, threads };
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
  const bridge = createWsBridge({ table, authorizeThreadOrigins: () => () => !!scope, logger: { warn() {} }, authorizeScopedResponse: (_sender, method, args) => method === 'thread-scope:get' || args[0] === scope?.namespace });
  const waiting = new Map(); let sequence = 0;
  const socket = { send(raw) { const { id, ok, result, error } = JSON.parse(raw); const entry = waiting.get(id); waiting.delete(id);
    if (ok) entry.resolve(result); else entry.reject(Object.assign(new Error(error.message), { code: error.code })); } };
  bridge.addSocket(socket);
  const timedOut = new Set(slow ? ['thread-scope:get'] : []);
  const late = () => Object.assign(new Error('Thread read timed out'), { code: 'thread_read_timeout' });
  const cc = buildCc({ connectionState, on() {}, fire() {}, call(method, ...args) {
    if (timedOut.has(method)) return Promise.reject(late());
    if (held?.method === method) return new Promise((_, reject) => held.reads.push(() => reject(late())));
    return new Promise((resolve, reject) => { waiting.set(++sequence, { resolve, reject });
      void bridge.handleMessage(socket, JSON.stringify({ id: sequence, method, args })); });
  } }, {});
  const host = doc.querySelector('#host'), mount = createThreadPopover(cc), lost = [], revoked = [], bound = [];
  const control = mount(host, { ...options, env, onScopeLost: () => lost.push(true), onRevoke: (_handle, thread) => revoked.push(thread),
    onBinding: (_handle, _thread, chat) => bound.push(chat) });
  t.after(() => { control.destroy(); env.close(); });
  await flush();
  if (select) { host.querySelector('[aria-label="Open Existing"]').click(); await flush(); }
  return { host, env, fail, control, reads, lost, revoked, bound, timedOut, mount, connection: connectionState,
    hold(method) { held = { method, reads: [] }; }, release() { const { reads } = held; held = null; for (const fail of reads) fail(); },
    setShow(value) { show = value; },    setList(value) { list = value; }, setScope(value) { scope = value; },
    text: () => host.textContent,
    title: () => host.querySelector('.next-chat-title')?.textContent,
    pauses: () => [...timers.values()].map(item => item.ms).filter(ms => ms >= 1000 && ms !== 30000), // Promise markers have their own 30 seconds.
    async pass(ms) {
      for (const [key, item] of [...timers]) {
        item.ms -= ms;
        if (item.ms <= 0 && timers.delete(key)) void item.fn();
      }
      await flush();
    },
    async poll() { for (const [key, item] of [...timers]) if (timers.delete(key)) await item.fn(); await flush(); } };
}
const WAITING = /slow|trying again/i;
const RING = '.next-history-note .next-ring, .threads-empty .next-ring';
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
    assert.doesNotMatch(s.text(), WAITING);
    assert.deepEqual([s.lost.length, s.revoked.length], [0, 0]);
    delete s.fail[type];
    await s.poll();
    visible(s);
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
});

test('a slow account check is not a lost account', async t => {
  const s = await open(t);
  s.timedOut.add('thread-scope:get');
  s.fail[TIMELINE] = refusal(TIMELINE, 'server_overloaded');
  await s.poll();
  visible(s); assert.equal(s.lost.length, 0);
  assert.doesNotMatch(s.text(), WAITING);
  s.timedOut.clear(); delete s.fail[TIMELINE];
  await s.poll(); visible(s);
});

test('a thread whose first read fails says nothing about it and opens when the daemon answers', async t => {
  const s = await open(t, { fail: { [SHOW]: refusal(SHOW, 'server_overloaded') } });
  const ring = () => s.host.querySelector('.threads-history .next-history-note .next-ring');
  assert.equal(s.title(), 'Existing');
  assert.ok(ring());
  assert.doesNotMatch(s.text(), /unavailable|loading/i);
  assert.doesNotMatch(s.text(), WAITING);
  await s.poll();
  assert.doesNotMatch(s.text(), WAITING);
  assert.ok(ring());
  delete s.fail[SHOW];
  await s.poll(); await s.poll();
  visible(s); assert.equal(ring(), null);
  assert.deepEqual(s.revoked, []);
});

for (const type of [TIMELINE, SHOW]) for (const code of ['thread_ledger_unauthorized', 'thread_not_found', 'thread_disabled', 'thread_direct_unauthorized', 'thread_public_read_unauthorized']) {
  test(`a real refusal empties the thread at once (${code} on ${type})`, async t => {
    const s = await open(t);
    s.fail[type] = refusal(type, code);
    await s.poll();
    assert.doesNotMatch(s.text(), /Both checks passed/);
    assert.equal(s.title(), 'Thread unavailable');
    assert.equal(s.host.querySelector(RING), null);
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

const CHANNELS = { scope: 'thread-scope:get', list: 'thread-ledger:list', show: 'thread-ledger:show', timeline: 'thread-ledger:timeline' };
const COMMANDS = { list: LIST, show: SHOW, timeline: TIMELINE };
test('no failing read of any kind takes an open thread away', async t => {
  const s = await open(t);
  const everyRead = async () => { await s.mount.readBrowse({ refresh: true }); await s.poll(); await flush(); };
  const stays = (kind, name) => {
    assert.deepEqual([kind, name, s.lost.length, s.revoked.length], [kind, name, 0, 0]);
    visible(s);
  };
  for (const [kind, method] of Object.entries(CHANNELS)) {
    s.timedOut.add(method);
    for (let n = 0; n < 3; n++) { await everyRead(); stays(kind, 'timeout'); }
    s.timedOut.delete(method);
    for (const [name, failure] of COMMANDS[kind] ? FAILURES : []) {
      s.fail[COMMANDS[kind]] = failure(COMMANDS[kind]);
      await everyRead(); stays(kind, name);
      delete s.fail[COMMANDS[kind]];
    }
    // Held past every timer that is due, then timed out.
    s.hold(method);
    const reads = [everyRead()];
    for (let n = 0; n < 3; n++) { await flush(); reads.push(s.poll()); }
    await flush(); stays(kind, 'held');
    s.release(); await Promise.all(reads); await flush(); stays(kind, 'held, then timed out');
    await everyRead(); await everyRead();
    stays(kind, 'recovered');
  }
});

const OTHER = 'thr-' + 'd'.repeat(32);
const REASONS = {
  'access refused': s => { s.fail[SHOW] = refusal(SHOW, 'thread_ledger_unauthorized'); },
  'another account': s => s.setScope({ namespace: 'b'.repeat(64) }),
  'no account': s => s.setScope(null),
  'another connection': s => { s.connection.epoch = 2; },
  'a closed connection': s => { s.connection.open = false; },
  'a combined thread': s => s.setShow({ ...wire.show, state: 'finished', merged_into: OTHER, canonical_thread_id: OTHER }),
  'a removed thread': s => s.setShow({ ...wire.show, state: 'unregistered' }),
  'the person leaving it': s => s.host.querySelector('.threads-back').click(),
};
test('each reason that ends an open thread empties it at once', async t => {
  for (const [name, happen] of Object.entries(REASONS)) await t.test(name, async t => {
    const s = await open(t);
    visible(s);
    happen(s);
    await s.poll();
    assert.doesNotMatch(s.text(), /Both checks passed/);
    assert.equal(s.host.querySelector('[data-next-message]'), null);
  });
});

test('failures in one thread do not slow down the first retry of the next', async t => {
  const second = { ...wire.list.threads[0], thread_id: OTHER, canonical_thread_id: OTHER, title: 'Second' };
  const s = await open(t, { threads: [wire.list.threads[0], second] });
  s.fail[TIMELINE] = refusal(TIMELINE, 'server_overloaded');
  for (let i = 0; i < 5; i++) await s.poll();
  assert.deepEqual(s.pauses(), [60000]);
  s.host.querySelector('.threads-back').click(); await flush();
  s.fail[SHOW] = refusal(SHOW, 'server_overloaded');
  s.host.querySelector('[aria-label="Open Second"]').click(); await flush();
  assert.equal(s.title(), 'Second');
  assert.deepEqual(s.pauses(), [5000]);
});

test('a thread opened while the account check is slow opens when the answer comes', async t => {
  const s = await open(t, { select: false, slow: true });
  assert.equal(s.text(), ''); assert.ok(s.host.querySelector('.threads-empty .next-ring'));
  assert.deepEqual(s.pauses(), [5000]);
  await s.poll();
  assert.deepEqual(s.pauses(), [10000]);
  assert.equal(s.text(), ''); assert.ok(s.host.querySelector('.threads-empty .next-ring'));
  s.timedOut.clear();
  await s.poll();
  s.host.querySelector('[aria-label="Open Existing"]').click(); await flush();
  visible(s);
  assert.equal(s.lost.length, 0);
});

test('a first list read that fails keeps the ring until the list or a refusal arrives', async t => {
  const ring = s => s.host.querySelector('.threads-empty .next-ring');
  for (const [name, failure] of FAILURES) await t.test(name, async t => {
    const s = await open(t, { select: false, fail: { [LIST]: failure(LIST) } });
    assert.ok(ring(s));
    assert.doesNotMatch(s.text(), /No threads|Loading|unavailable/i);
    await s.poll();
    assert.ok(ring(s));
    delete s.fail[LIST];
    await s.poll();
    assert.equal(ring(s), null);
    assert.ok(s.host.querySelector('[aria-label="Open Existing"]'));
  });
  await t.test('a refusal', async t => {
    const s = await open(t, { select: false, fail: { [LIST]: refusal(LIST, 'server_overloaded') } });
    s.fail[LIST] = refusal(LIST, 'thread_ledger_unauthorized');
    await s.poll();
    assert.equal(ring(s), null);
  });
  await t.test('an answer without threads', async t => {
    const s = await open(t, { select: false, threads: [] });
    assert.equal(ring(s), null);
    assert.match(s.text(), /No threads to show\./);
  });
});

test('a thread opened directly does not wait for a list that fails', async t => {
  const s = await open(t, { select: false, options: { initialThreadId: id }, fail: { [LIST]: refusal(LIST, 'server_overloaded') } });
  visible(s);
  assert.equal(s.host.querySelector(RING), null);
  s.host.querySelector('.threads-back').click(); await flush();
  assert.ok(s.host.querySelector('.threads-empty .next-ring'));
  delete s.fail[LIST];
  await s.poll();
  assert.ok(s.host.querySelector('[aria-label="Open Existing"]'));
});

test('a thread opened directly while nothing answers opens when the service is back', async t => {
  const fail = { [LIST]: refusal(LIST, 'server_overloaded'), [SHOW]: refusal(SHOW, 'server_overloaded') };
  const s = await open(t, { select: false, options: { initialThreadId: id }, fail });
  assert.ok(s.host.querySelector('.threads-history .next-ring'));
  assert.doesNotMatch(s.text(), /unavailable|No threads/i);
  delete s.fail[LIST]; delete s.fail[SHOW];
  await s.poll(); await s.poll();
  visible(s);
  assert.equal(s.host.querySelector(RING), null);
});

test('the picker keeps the ring until its first list, then stops reading', async t => {
  const s = await open(t, { select: false, options: { switchFrom: OTHER }, fail: { [LIST]: refusal(LIST, 'server_overloaded') } });
  assert.ok(s.host.querySelector('.threads-empty .next-ring'));
  assert.doesNotMatch(s.text(), /No threads/);
  delete s.fail[LIST];
  await s.poll();
  assert.equal(s.host.querySelector(RING), null);
  assert.match(s.text(), /Existing/);
  const count = s.reads.length;
  await s.pass(120000);
  assert.equal(s.reads.length, count);
});

const supported = { ...wire.list, view: 'open_attention', thread_list_changes_v1: true };

test('browse updates use the last accepted answer and retry a failed safety read promptly', async t => {
  const s = await open(t, { select: false, initialList: supported });
  await s.pass(59999);
  assert.deepEqual(s.reads, [LIST]);
  const renamed = { ...supported, threads: [{ ...supported.threads[0], title: 'Missed change' }] };
  s.setList(renamed);
  await s.pass(1);
  assert.deepEqual(s.reads, [LIST, LIST]);
  assert.match(s.text(), /Missed change/);
  s.fail[LIST] = refusal(LIST, 'server_overloaded');
  await s.pass(60000);
  assert.match(s.text(), /Missed change/);
  delete s.fail[LIST];
  for (const support of [false, 'true', 1, undefined]) {
    s.setList({ ...supported, thread_list_changes_v1: support });
    const count = s.reads.length;
    await s.pass(4999);
    assert.equal(s.reads.length, count);
    await s.pass(1);
    assert.equal(s.reads.length, count + 1);
  }
  s.fail[LIST] = refusal(LIST, 'thread_ledger_unauthorized');
  await s.pass(5000);
  assert.doesNotMatch(s.text(), /Existing/);
});

test('browse updates pause while hidden, refresh on return and stop on disposal', async t => {
  const { setHidden } = require('./helpers/fake_microphone');
  const s = await open(t, { select: false, initialList: supported });
  setHidden(s.env.document, true);
  await s.pass(70000);
  assert.deepEqual(s.reads, [LIST]);
  setHidden(s.env.document, false);
  s.env.dispatchEvent(new s.env.Event('focus'));
  await s.pass(1000);
  assert.deepEqual(s.reads, [LIST, LIST]);
  s.control.destroy();
  await s.pass(70000);
  assert.deepEqual(s.reads, [LIST, LIST]);
});

test('browse updates downgrade immediately on a reconnect to an older service', async t => {
  const s = await open(t, { select: false, initialList: supported });
  assert.deepEqual(s.pauses(), [60000]);
  s.setList({ ...wire.list, view: 'open_attention' });
  s.control.listChanged();
  await flush();
  assert.deepEqual(s.pauses(), [5000]);
  await s.pass(4999);
  assert.deepEqual(s.reads, [LIST, LIST]);
  await s.pass(1);
  assert.deepEqual(s.reads, [LIST, LIST, LIST]);
});

test('browse updates cannot restore a retired scope from an outstanding answer', async t => {
  const s = await open(t, { select: false, initialList: supported });
  const gate = require('./helpers/fake_microphone').deferred();
  s.setList(gate.promise);
  s.control.listChanged();
  await flush();
  assert.deepEqual(s.reads, [LIST, LIST]);
  s.control.listChanged();
  s.mount.retireScope();
  assert.doesNotMatch(s.text(), /Existing/);
  gate.resolve(supported);
  await s.pass(70000);
  assert.doesNotMatch(s.text(), /Existing/);
  assert.deepEqual(s.reads, [LIST, LIST]);
});

test('browse updates stop on selection and read once on Back', async t => {
  const s = await open(t, { select: false, initialList: supported });
  s.host.querySelector('[aria-label="Open Existing"]').click();
  await flush();
  s.control.listChanged();
  await s.pass(60000);
  assert.equal(s.reads.filter(type => type === LIST).length, 1);
  s.host.querySelector('.threads-back').click();
  await flush();
  assert.equal(s.reads.filter(type => type === LIST).length, 2);
  assert.deepEqual(s.pauses(), [60000]);
});

for (const hidden of [false, true]) {
  test('browse updates honor an outstanding refusal while ' + (hidden ? 'hidden' : 'visible'), async t => {
    const { deferred, setHidden } = require('./helpers/fake_microphone');
    const s = await open(t, { select: false, initialList: supported });
    const gate = deferred();
    s.setList(gate.promise);
    s.control.listChanged();
    await flush();
    assert.deepEqual(s.reads, [LIST, LIST]);
    if (hidden) setHidden(s.env.document, true);
    gate.reject(Object.assign(new Error('Thread scope unavailable'), { code: 'thread_unavailable' }));
    await flush();
    assert.doesNotMatch(s.text(), /Existing/);
    s.timedOut.add('thread-ledger:list');
    if (hidden) setHidden(s.env.document, false);
    else s.control.listChanged();
    await flush();
    assert.doesNotMatch(s.text(), /Existing/);
  });
}
