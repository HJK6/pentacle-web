'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

const KEY = 'pentacle.next.unsent', ACCOUNT = 'a'.repeat(64), OTHER = 'b'.repeat(64);
// A service that outlives the page, and the storage of one tab.
function tab() {
  const world = { connected: true, answer: async () => ({ ok: true }), sends: [], account: ACCOUNT, epoch: 1, saved: null };
  return Object.assign(world, { async page(t, config) {
    const app = openApp(t, { sessions: [assistant, chat('a')], configure(window) {
      if (config) window.__PENTACLE_CONFIG__ = config;
      if (world.saved) window.sessionStorage.setItem(KEY, world.saved);
    }, cc: {
      webConnectionState: () => ({ epoch: world.epoch, open: true }),
      getChatStreamState: async () => ({ connected: world.connected, sessions: [assistant, chat('a')], events: [] }),
      threadScopeGet: async () => world.account && { namespace: world.account, connectionGeneration: String(world.epoch) },
      requestStreamEvents: async () => world.connected ? { ok: true } : { ok: false, error: 'Stream disconnected' },
      chatSendReceipt: async () => ({ ok: false, error: 'unavailable' }),
      chatSendCorrelated: (host, session, text, requestId, optimisticId) => {
        world.sends.push({ text, requestId, optimisticId });
        return world.answer();
      } } });
    await settle(); app.open('fixture:a'); await settle();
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

test('a message sent while the service is away outlives a reload and goes out once when it is back', async t => {
  const world = tab(); world.connected = false;
  world.answer = async () => ({ ok: false, error: 'Stream disconnected' });
  let app = await world.page(t);
  app.store.sendTurn('fixture:a', 'Synthetic waiting message'); await settle(); app.leave();

  app = await world.page(t);
  assert.equal(app.count('Synthetic waiting message'), 1);
  assert.match(app.row().textContent, /sending/i);
  assert.equal(app.box(), '');
  assert.equal(world.sends.length, 1, 'nothing goes out while the service is away');

  world.connected = true; world.answer = async () => ({ ok: true });
  app.frame({ connected: true }); await settle(); await settle();
  assert.equal(world.sends.length, 2);
  assert.deepEqual(world.sends[1], world.sends[0], 'the same message under the same identities');
  app.frame({ type: 'chat.event', event: { stream_id: 'fixture:a', host: 'fixture', session_name: 'a', provider: 'claude',
    kind: 'USER', daemon_seq: 1, timestamp: new Date().toISOString(), text: 'Synthetic waiting message',
    optimistic_id: world.sends[0].optimisticId, request_id: world.sends[0].requestId,
    raw: { receipt_state: 'landed', receipt_delivery: 'landed' } } });
  await settle();
  assert.equal(app.count('Synthetic waiting message'), 1);
  app.leave(); assert.equal(world.saved, null, 'a message that arrived is not kept');
});

test('a message nobody could ask about for half an hour comes back as failed, never as sending for ever', async t => {
  const world = tab(); world.connected = false;
  world.answer = async () => ({ ok: false, error: 'Stream disconnected' });
  let app = await world.page(t);
  app.store.sendTurn('fixture:a', 'Synthetic old message'); await settle(); app.leave();
  const [saved] = JSON.parse(world.saved);
  world.saved = JSON.stringify([{ ...saved, startedAt: saved.startedAt - 31 * 60 * 1000 }]);
  app = await world.page(t);
  assert.ok(app.retry());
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
