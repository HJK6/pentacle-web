'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

const KEY = 'pentacle.next.unsent', ACCOUNT = 'a'.repeat(64), OTHER = 'b'.repeat(64);
// A service that outlives the page, and the storage of one tab.
function tab() {
  const world = { connected: true, answer: async () => ({ ok: true }), sends: [], asked: [], account: ACCOUNT, epoch: 1, saved: null,
    sessions: [assistant, chat('a')], receipt: () => ({ ok: false, error: 'unavailable' }) };
  return Object.assign(world, { async page(t, config) {
    const app = openApp(t, { sessions: world.sessions, configure(window) {
      if (config) window.__PENTACLE_CONFIG__ = config;
      if (world.saved) window.sessionStorage.setItem(KEY, world.saved);
    }, cc: {
      webConnectionState: () => ({ epoch: world.epoch, open: true }),
      getChatStreamState: async () => ({ connected: world.connected, sessions: world.sessions, events: [] }),
      threadScopeGet: async () => world.account && { namespace: world.account, connectionGeneration: String(world.epoch) },
      requestStreamEvents: async () => world.connected ? { ok: true } : { ok: false, error: 'Stream disconnected' },
      chatSendReceipt: async (stream, request) => {
        if (!world.connected) return { ok: false, error: 'Stream disconnected' };
        world.asked.push(request); return world.receipt(stream, request);
      },
      chatSendCorrelated: (host, session, text, requestId, optimisticId) => {
        world.sends.push({ text, requestId, optimisticId });
        return world.answer();
      } } });
    await settle(); app.open(world.sessions[1].stream_id); await settle();
    const pane = css => app.$('[data-pane=chat] ' + css);
    return Object.assign(app, { row: () => pane('.slot-chat-send-status'), retry: () => pane('.slot-chat-send-retry'), pane,
      count: words => pane('.thread-inner').textContent.split(words).length - 1,
      box: () => pane('[data-next-message]').value,
      leave() { world.saved = app.window.sessionStorage.getItem(KEY); } });
  } });
}

test('a refused message is still there after a reload, with Retry and ×, and not in the box', async t => {
  const world = tab(), refused = async () => ({ ok: false, error: 'Synthetic refusal', phase: 'not_started' });
  world.answer = refused;
  let app = await world.page(t);
  app.store.sendTurn('fixture:a', 'Synthetic refused message'); await settle();
  assert.ok(app.retry(), 'the message is refused');
  app.leave();

  app = await world.page(t);
  assert.equal(app.count('Synthetic refused message'), 1);
  assert.match(app.row().textContent, /Failed/i);
  assert.equal(app.box(), '');
  assert.equal(world.sends.length, 1, 'a reload sends nothing by itself');

  world.answer = async () => ({ ok: true });
  app.retry().click(); await settle();
  assert.equal(world.sends.length, 2);
  assert.equal(world.sends[1].text, 'Synthetic refused message');
  assert.notEqual(world.sends[1].requestId, world.sends[0].requestId, 'Retry is a new attempt');

  // A copied tab holds the same row. The service merges one request, however late it comes.
  app = await world.page(t);
  app.retry().click(); await settle();
  assert.deepEqual(world.sends[2], world.sends[1], 'Retry in a copied tab is the same request');
});

test('a message removed with × stays away after a reload', async t => {
  const world = tab();
  world.answer = async () => ({ ok: false, error: 'Synthetic refusal', phase: 'not_started' });
  let app = await world.page(t);
  app.store.sendTurn('fixture:a', 'Synthetic removed message'); await settle(); app.leave();
  app = await world.page(t);
  app.pane('.slot-chat-send-discard').click(); await settle();
  assert.equal(app.count('Synthetic removed message'), 0);
  app.leave(); assert.equal(world.saved, null);
  app = await world.page(t);
  assert.equal(app.count('Synthetic removed message'), 0);
});

const NOT_FOUND = () => ({ ok: true, found: false, receipts: [] });
const receipt = state => (stream, request) => ({ ok: true, found: true, receipts: [{ request_id: request, to_stream_id: stream, state, delivery: state }] });
// A message on its way when the page was reloaded: nobody knows whether it arrived.
async function leftOpen(t) {
  const world = tab(); world.connected = false; world.receipt = NOT_FOUND;
  world.answer = async () => ({ ok: false, error: 'Stream disconnected' });
  const app = await world.page(t);
  app.store.sendTurn('fixture:a', 'Synthetic waiting message'); await settle(); app.leave();
  world.answer = async () => ({ ok: true });
  return world;
}
async function back(world, app) { world.connected = true; app.frame({ connected: true }); await settle(); await settle(); }

test('a message sent while the service is away outlives a reload, and only the person sends it again', async t => {
  const world = await leftOpen(t), app = await world.page(t);
  assert.equal(app.count('Synthetic waiting message'), 1);
  assert.match(app.row().textContent, /sending/i);
  assert.equal(app.box(), '');

  await back(world, app);
  assert.equal(world.sends.length, 1, 'nothing goes out by itself');
  assert.ok(world.asked.includes(world.sends[0].requestId), 'the service is asked first');
  app.retry().click(); await settle();
  assert.deepEqual(world.sends[1], world.sends[0], 'the same message under the same identities');
  app.frame({ type: 'chat.event', event: { stream_id: 'fixture:a', host: 'fixture', session_name: 'a', provider: 'claude',
    kind: 'USER', daemon_seq: 1, timestamp: new Date().toISOString(), text: 'Synthetic waiting message',
    optimistic_id: world.sends[0].optimisticId, request_id: world.sends[0].requestId,
    raw: { receipt_state: 'landed', receipt_delivery: 'landed' } } });
  await settle();
  assert.equal(app.count('Synthetic waiting message'), 1);
  app.leave(); assert.equal(world.saved, null, 'a message that arrived is not kept');
});

test('a restored message does not go out by itself after a later connection loss either', async t => {
  const world = await leftOpen(t), app = await world.page(t);
  world.receipt = () => ({ ok: false, error: 'unavailable' });
  await back(world, app);
  app.frame({ connected: false }); await settle();
  app.frame({ type: '__reconnect', generation: 0, next_generation: 1 }); await settle();
  app.disconnect({ epoch: 1 }); world.epoch = 2; app.reconnect({ epoch: 2 }); await settle(); await settle();
  assert.equal(world.sends.length, 1);
  assert.match(app.row().textContent, /sending/i, 'without an answer it is not called failed');
});

test('a Retry the connection cut off is not repeated by itself', async t => {
  const world = await leftOpen(t), app = await world.page(t);
  await back(world, app);
  world.receipt = () => ({ ok: false, error: 'unavailable' });
  world.answer = async () => { throw Object.assign(new app.window.Error('pentacle web host connection lost'), { code: 'pentacle_web_host_connection_lost', webEpoch: 1 }); };
  app.retry().click(); await settle();
  assert.equal(world.sends.length, 2);
  world.answer = async () => ({ ok: true });
  app.disconnect({ epoch: 1 }); world.epoch = 2; app.reconnect({ epoch: 2 }); await settle(); await settle();
  assert.equal(world.sends.length, 2);
});

test('an old message that did arrive is never shown as failed', async t => {
  const world = await leftOpen(t), [saved] = JSON.parse(world.saved);
  world.connected = true; world.receipt = receipt('landed');
  world.saved = JSON.stringify([{ ...saved, createdAt: saved.createdAt - 31 * 60 * 1000 }]);
  const app = await world.page(t); await settle();
  assert.deepEqual(world.asked.slice(0, 1), [saved.requestId]);
  assert.equal(app.retry(), null);
  assert.equal(world.sends.length, 1);
});

test('a message once called failed for want of a receipt is asked about again after the next reload', async t => {
  const world = await leftOpen(t); world.connected = true;
  let app = await world.page(t); await settle();
  assert.ok(app.retry(), 'not found, so failed'); app.leave();
  world.asked = []; world.receipt = receipt('landed');
  app = await world.page(t); await settle();
  assert.deepEqual(world.asked.slice(0, 1), [world.sends[0].requestId]);
  assert.equal(app.retry(), null);
  assert.equal(world.sends.length, 1);
});

test('a message the service refused after all gets the next request on Retry', async t => {
  const world = await leftOpen(t); world.connected = true; world.receipt = receipt('not_landed');
  const app = await world.page(t); await settle();
  app.retry().click(); await settle();
  assert.equal(world.sends.length, 2);
  assert.notEqual(world.sends[1].requestId, world.sends[0].requestId);
});

test('Retry does not send the words to another agent under the same name', async t => {
  const world = await leftOpen(t); world.connected = true;
  world.sessions = [assistant, chat('a', { session_generation: 'generation-other' })];
  let app = await world.page(t); await settle();
  for (let i = 0; i < 2; i++) { app.retry().click(); await settle(); assert.equal(world.sends.length, 1); }
  app.leave(); app = await world.page(t); await settle();
  app.retry().click(); await settle();
  assert.equal(world.sends.length, 1);
  assert.equal(app.count('Synthetic waiting message'), 1, 'the words stay readable');
  assert.equal(app.box(), '');
});

// A storage that takes no more than it holds now, or nothing at all.
function full(app, room = app.window.sessionStorage.getItem(KEY)?.length ?? 0) {
  const storage = Object.getPrototypeOf(app.window.sessionStorage), { setItem } = storage;
  storage.setItem = function (key, value) { if (value.length > room) throw new Error('QuotaExceededError'); return setItem.call(this, key, value); };
}
const copies = app => JSON.parse(app.window.sessionStorage.getItem(KEY) || '[]').map(row => row.text);

test('in a full storage the earlier messages keep their copy, and none is older than the page', async t => {
  for (const room of [undefined, 0]) {
    const world = tab(); world.answer = async () => ({ ok: false, error: 'Synthetic refusal', phase: 'not_started' });
    const app = await world.page(t);
    const first = app.store.sendTurn('fixture:a', 'Synthetic first message'); await settle();
    full(app, room);
    app.store.sendTurn('fixture:a', 'Synthetic second message'); await settle();
    assert.deepEqual(copies(app), ['Synthetic first message']);
    // The first one goes out under another request: its old copy would offer it again.
    world.answer = async () => ({ ok: true });
    app.store.retryOptimisticSend(first); await settle();
    assert.ok(!(app.window.sessionStorage.getItem(KEY) || '').includes(world.sends[0].requestId));
    if (room !== 0) assert.deepEqual(copies(app), ['Synthetic first message'], 'it keeps a copy under its new request');
  }
});

test('failed, reloaded, sent with Retry: it goes out once, also in a full storage', async t => {
  for (const room of [Infinity, undefined, 0]) {
    const world = tab(); world.receipt = NOT_FOUND;
    world.answer = async () => ({ ok: false, error: 'Synthetic refusal', phase: 'not_started' });
    let app = await world.page(t);
    app.store.sendTurn('fixture:a', 'Synthetic refused message'); await settle(); app.leave();
    app = await world.page(t); full(app, room);
    world.answer = async () => ({ ok: true }); world.receipt = receipt('landed');
    app.retry().click(); await settle(); app.leave();
    app = await world.page(t); await settle();
    const again = app.retry(); again?.click(); await settle();
    assert.equal(new Set(world.sends.slice(1).map(send => send.requestId)).size, 1, 'one request, whatever the storage kept');
    assert.equal(again, null, 'nothing is offered a second time');
  }
});

test('an older copy left in a full storage only asks, and a message that arrived is not offered again', async t => {
  const world = await leftOpen(t), [saved] = JSON.parse(world.saved);
  world.connected = true; world.receipt = receipt('landed');
  const app = await world.page(t); full(app, 0); await settle();
  // The page is reloaded before anything could change the copy.
  world.saved = JSON.stringify([saved]); world.asked = [];
  const next = await world.page(t); await settle();
  assert.deepEqual(world.asked.slice(0, 1), [saved.requestId]);
  assert.equal(next.retry(), null);
  assert.equal(world.sends.length, 1);
});

test('a damaged copy does not stop the page, and its sound rows are kept', async t => {
  const world = await leftOpen(t), [saved] = JSON.parse(world.saved);
  world.saved = JSON.stringify([null, 7, 'x', [], {}, { ...saved, text: null }, { ...saved, requestId: 5 }, saved]);
  const app = await world.page(t);
  assert.equal(app.count('Synthetic waiting message'), 1);
  assert.equal(world.sends.length, 1);
});

test('on a page several people open, a kept message shows only for the account that wrote it', async t => {
  const shared = { verifyPageViewer: true }, world = tab();
  world.answer = async () => ({ ok: false, error: 'Synthetic refusal', phase: 'not_started' });
  let app = await world.page(t, shared);
  app.store.sendTurn('fixture:a', 'Synthetic private message'); await settle(); app.leave();
  const kept = world.saved;
  assert.ok(kept);

  world.account = null;
  app = await world.page(t, shared);
  assert.equal(app.count('Synthetic private message'), 0, 'not before the account is known');
  world.account = OTHER;
  app = await world.page(t, shared);
  assert.equal(app.count('Synthetic private message'), 0);
  app.leave(); assert.equal(world.saved, null, 'another account ends it');
  world.account = ACCOUNT; world.saved = kept;
  app = await world.page(t, shared);
  assert.equal(app.count('Synthetic private message'), 1);
});

for (const removedBeforeReload of [false, true])
  test(`a refused thread message follows its thread after the agent leaves (removed before reload ${removedBeforeReload})`, async t => {
    const world = tab(), words = 'Keep this for my thread', threadId = 'thr-' + '5'.repeat(32);
    const registration = { namespace: ACCOUNT, threadId, streamId: 'fixture:a', generation: 'generation-a' };
    world.answer = async () => ({ ok: false, code: 'thread_chat_stale', error: 'Synthetic refusal' });
    let app = await world.page(t);
    const verify = Object.assign(async () => {}, { registration });
    const id = app.store.sendTurn('fixture:a', words, [], { registered: { verify } });
    await settle();
    assert.deepEqual([...app.store.unsentThreadMessages(ACCOUNT, threadId)].map(row => row.id), [id]);
    world.sessions = [assistant, chat('b')];
    if (removedBeforeReload) {
      app.frame({ type: 'session.inventory', sessions: world.sessions }); await settle();
    }
    app.leave();
    for (let i = 0; i < 2; i++) {
      app = await world.page(t);
      const refused = app.store.unsentThreadMessages(ACCOUNT, threadId);
      assert.deepEqual([...refused].map(row => [row.id, row.text]), [[id, words]]);
      assert.equal(app.store.unsentThreadMessages(ACCOUNT, 'other').length, 0);
      assert.equal(app.count(words), 0, 'the new chat never gets the old message');
      app.leave();
    }
    app.store.dropUnsentThreadMessage(id); app.leave();
    assert.equal(world.saved, null);
    assert.equal(world.sends.length, 1);
  });

test('removing the old agent before reload keeps the order of two refusals', async t => {
  const world = tab(), threadId = 'thr-' + '5'.repeat(32), answers = [];
  const registration = { namespace: ACCOUNT, threadId, streamId: 'fixture:a', generation: 'generation-a' };
  world.answer = () => new Promise(resolve => answers.push(resolve));
  const app = await world.page(t), verify = Object.assign(async () => {}, { registration });
  for (const words of ['First', 'Second']) app.store.sendTurn('fixture:a', words, [], { registered: { verify } });
  await settle();
  assert.equal(answers.length, 2);
  for (const refuse of answers.reverse()) {
    refuse({ ok: false, code: 'thread_chat_stale', error: 'Synthetic refusal' }); await settle();
  }
  world.sessions = [assistant, chat('b')];
  app.frame({ type: 'session.inventory', sessions: world.sessions }); await settle(); app.leave();
  const next = await world.page(t);
  const rows = next.store.unsentThreadMessages(ACCOUNT, threadId);
  assert.deepEqual([...rows].sort((a, b) => a.order - b.order).map(row => row.text), ['First', 'Second']);
  assert.equal(world.sends.length, 2);
});

for (const departed of [false, true])
  test(`a shared page never restores another writer's refused thread row (agent gone ${departed})`, async t => {
    const world = tab(), shared = { verifyPageViewer: true }, words = 'Private thread words';
    const threadId = 'thr-' + '5'.repeat(32);
    const registration = { namespace: ACCOUNT, threadId, streamId: 'fixture:a', generation: 'generation-a' };
    world.answer = async () => ({ ok: false, code: 'thread_chat_stale', error: 'Synthetic refusal' });
    let app = await world.page(t, shared);
    const verify = Object.assign(async () => {}, { registration });
    app.store.sendTurn('fixture:a', words, [], { registered: { verify } });
    await settle(); app.leave();
    const saved = world.saved;
    assert.equal(JSON.parse(saved)[0].account, ACCOUNT);
    if (departed) world.sessions = [assistant, chat('b')];
    for (const account of [null, OTHER]) {
      world.account = account;
      app = await world.page(t, shared);
      assert.equal(app.count(words), 0);
      assert.equal(app.store.unsentThreadMessages(ACCOUNT, threadId).length, 0);
      assert.equal(app.store.unsentThreadMessages(OTHER, threadId).length, 0);
    }
    world.account = ACCOUNT;
    app = await world.page(t, shared);
    assert.equal(app.store.unsentThreadMessages(ACCOUNT, threadId).length, 1);
    assert.equal(world.sends.length, 1);
  });

for (const reload of [false, true])
  test(`Retry keeps a message written while the service returns null (reload ${reload})`, async t => {
    const world = tab(), words = 'While away';
    world.answer = async () => ({ ok: false, error: 'Synthetic refusal', phase: 'not_started' });
    let app = await world.page(t);
    async function connect(account) {
      if (reload) app.leave(); else app.disconnect({ epoch: world.epoch });
      world.account = account;
      world.epoch++;
      if (reload) app = await world.page(t); else app.reconnect({ epoch: world.epoch });
      await settle(); await settle();
    }
    await connect(null);
    app.store.sendTurn('fixture:a', words); await settle();
    assert.ok(app.retry());
    await connect(ACCOUNT);
    assert.equal(app.count(words), 1);
    assert.ok(app.retry());
    assert.equal(world.sends.length, 1);
  });
