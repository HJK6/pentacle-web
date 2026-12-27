'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

// Held snapshot and probe reads; records when the store is told it may send again.
async function open(t) {
  const snapshots = [], probes = [], ready = [], painted = [];
  let connection = { epoch: 1, open: true };
  const sessions = [assistant, chat('a')];
  const app = openApp(t, { sessions, cc: {
    webConnectionState: () => connection,
    getChatStreamState: () => new Promise((resolve, reject) => snapshots.push({ resolve, reject })),
    requestStreamEvents: args => args.limit === 1 ? new Promise(resolve => probes.push({ args, resolve }))
      : Promise.resolve({ ok: true }),
    chatSendCorrelated: () => new Promise(() => {}),
    chatSendReceipt: async () => ({ ok: true, state: 'unknown' }),
  }, configure(window) {
    const store = window.PentacleChatStore;
    store.webHostReady = epoch => ready.push(epoch);
    const apply = store.applyFrame.bind(store);
    store.applyFrame = frame => { if (frame?.type === 'snapshot') painted.push(frame); return apply(frame); };
  } });
  const good = () => ({ connected: true, sessions, events: [] });
  snapshots[0].resolve(good());
  await settle();
  painted.length = 0;
  return { app, snapshots, probes, ready, painted, good,
    drop() { app.disconnect({ epoch: connection.epoch }); },
    async connect(epoch) { connection = { epoch, open: true }; app.reconnect({ epoch }); await settle(); },
    move(epoch) { connection = { epoch, open: true }; },
    async answer(index, value) { snapshots[index].resolve(value); await settle(); } };
}

test('a snapshot from a connection that has since been replaced is neither painted nor releases sends', async t => {
  const s = await open(t);
  s.drop(); await s.connect(2);
  s.move(3);
  await s.answer(1, s.good());
  assert.deepEqual([s.ready, s.painted.length], [[], 0]);
  await s.connect(3);
  await s.answer(2, s.good());
  assert.deepEqual([s.ready, s.painted.length], [[3], 1]);
});

test('a ready push that races a not-ready snapshot reads once more, without polling', async t => {
  const s = await open(t);
  s.drop(); await s.connect(2);
  s.app.frame({ connected: true });
  await s.answer(1, { connected: false });
  assert.deepEqual(s.ready, []);
  assert.equal(s.snapshots.length, 3);
  await s.answer(2, s.good());
  assert.deepEqual(s.ready, [2]);
  assert.equal(s.snapshots.length, 3);
});

test('a refused or disconnected snapshot releases nothing and does not loop', async t => {
  const s = await open(t);
  s.drop(); await s.connect(2);
  s.snapshots[1].reject(new Error('auth refused'));
  await settle();
  assert.deepEqual([s.ready, s.snapshots.length], [[], 2]);
  s.app.frame({ connected: true });
  await settle();
  await s.answer(2, { connected: false });
  assert.deepEqual([s.ready, s.snapshots.length], [[], 3]);
});

test('with a send unresolved, a connected snapshot waits until a real daemon read succeeds', async t => {
  const s = await open(t);
  s.app.store.sendTurn('fixture:a', 'Synthetic unresolved message');
  await settle();
  s.drop(); await s.connect(2);
  await s.answer(1, s.good());
  assert.equal(s.probes.length, 1);
  assert.equal(s.probes[0].args.streamId, 'fixture:a');
  assert.deepEqual(s.ready, []);
  s.probes[0].resolve({ ok: false, error: 'Stream disconnected' });
  await settle();
  assert.deepEqual(s.ready, []);
  s.app.frame({ connected: true });
  await settle();
  await s.answer(2, s.good());
  s.probes[1].resolve({ ok: true });
  await settle();
  assert.deepEqual(s.ready, [2]);
});
