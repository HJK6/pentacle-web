'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

async function twoCards(t, options) {
  const app = openApp(t, options);
  await settle();
  app.open('fixture:a'); app.open('fixture:b');
  await settle();
  assert.deepEqual(app.cards(), ['fixture:a', 'fixture:b']);
  app.list = async sessions => { app.frame({ type: 'session.inventory', sessions }); await settle(); };
  return app;
}

test('a card closes only when its own listed chat leaves the daemon\'s list', async t => {
  const a = chat('a'), b = chat('b');
  const app = await twoCards(t, { sessions: [assistant, a, b] });
  const withA = row => row ? [assistant, row, b] : [assistant, b];
  await app.list(withA(null));
  await app.list(withA(null));
  assert.deepEqual(app.cards(), ['fixture:a', 'fixture:b'], 'a chat this connection never listed stays');

  await app.list(withA(a));
  for (const [change, what] of [
    [{ online: false, host_status: 'offline' }, 'an offline chat'],
    [{ visibility: 'nested' }, 'a chat hidden from the list'],
    [{ title: 'renamed' }, 'a renamed chat'],
    [{ session_generation: 'replacement' }, 'a replaced agent under the same id'],
  ]) {
    await app.list(withA({ ...a, ...change }));
    assert.deepEqual(app.cards(), ['fixture:a', 'fixture:b'], `${what} keeps its card`);
  }
  for (const status of [{ connected: true }, { connected: true, sessions: null }]) {
    app.frame(status);
    await settle();
    assert.deepEqual(app.cards(), ['fixture:a', 'fixture:b'], 'a frame without a list closes nothing');
  }
  await app.list(withA({ ...a, stream_id: 'other:a', host: 'other' }));
  assert.deepEqual(app.cards(), ['fixture:b'], 'the same name on another machine is another chat');
});

test('a resync that briefly lists without an open chat keeps its card and messages', async t => {
  const a = chat('a'), b = chat('b');
  const message = { stream_id: a.stream_id, host: a.host, session_name: a.session_name, provider: 'claude',
    kind: 'ASSIST_TEXT', daemon_seq: 1, message_id: 'm1', timestamp: '2026-01-01T00:00:01Z', text: 'Synthetic kept message' };
  let listed = [assistant, a, b];
  let app;
  const options = { sessions: [assistant, a, b], cc: {
    getChatStreamState: async () => ({ connected: true, sessions: listed, events: [] }),
    requestStreamEvents: async args => {
      if (args.streamId === a.stream_id) app.frame({ type: 'stream_events', stream_id: a.stream_id, events: [message] });
      return { ok: true, received: 1, nextBeforeDaemonSeq: null };
    },
  } };
  app = openApp(t, options);
  await settle(); app.open('fixture:a'); app.open('fixture:b'); await settle();
  const shown = () => app.$('[data-pane=chat] .thread-inner').textContent.split(message.text).length - 1;
  assert.equal(shown(), 1);
  listed = [assistant, b];
  app.disconnect({ epoch: 1 });
  app.reconnect({ epoch: 2 });
  await settle();
  assert.deepEqual(app.cards(), ['fixture:a', 'fixture:b']);
  app.frame({ type: 'session.inventory', sessions: [assistant, a, b] });
  await settle();
  assert.deepEqual(app.cards(), ['fixture:a', 'fixture:b']);
  assert.equal(shown(), 1);
});
