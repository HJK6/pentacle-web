'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

const event = (name, seq, text, kind = 'ASSIST_TEXT') => ({ stream_id: `fixture:${name}`, host: 'fixture',
  session_name: name, provider: 'claude', kind, daemon_seq: seq, message_id: `${name}-${seq}`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(), text });

test('an open chat keeps its messages under another chat\'s traffic and while its reread after a reconnect is slow', async t => {
  const reads = [];
  const sessions = [assistant, chat('a'), chat('b')];
  const app = openApp(t, { sessions, cc: {
    requestStreamEvents: args => args.streamId === 'fixture:a'
      ? new Promise(resolve => reads.push(resolve)) : Promise.resolve({ ok: true, complete: true, received: 0 }),
  } });
  await settle(); app.open('fixture:a'); await settle();
  const history = [event('a', 1, 'Fixture question from the reader', 'USER'), event('a', 2, 'Fixture first answer')];
  app.frame({ type: 'stream_events', stream_id: 'fixture:a', events: history });
  reads[0]({ ok: true, received: 2, nextBeforeDaemonSeq: null });
  await settle();
  const shown = text => app.$('[data-pane=chat] .thread-inner').textContent.split(text).length - 1;
  const intact = why => assert.deepEqual(history.map(row => shown(row.text)), history.map(() => 1), why);
  intact('both rows show');

  for (let seq = 100; seq < 180; seq++) app.frame({ type: 'chat.event', event: event('b', seq, 'x'.repeat(100000), 'TOOL_RESULT') });
  await settle();
  app.store.notifyListeners(); await settle();
  intact('another chat filling the cache does not evict the rows on screen');

  app.disconnect({ epoch: 1 });
  app.reconnect({ epoch: 2 });
  app.frame({ type: '__reconnect', generation: 1, next_generation: 2 });
  await settle();
  assert.equal(reads.length, 2, 'the chat is read again');
  intact('the rows stay while that read is outstanding');

  history.push(event('a', 3, 'Final written during the outage'));
  app.frame({ type: 'stream_events', stream_id: 'fixture:a', events: history });
  reads[1]({ ok: true, received: 3, nextBeforeDaemonSeq: null });
  await settle();
  intact('the reread adds the missed row once and repeats nothing');
});
