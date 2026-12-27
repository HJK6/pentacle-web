'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

test('a send lost with the host connection goes out once more, and only after the daemon answers a read', async t => {
  const sends = [], probes = [];
  let connection = { epoch: 1, open: true };
  const sessions = [assistant, chat('a')];
  const app = openApp(t, { sessions, cc: {
    webConnectionState: () => connection,
    requestStreamEvents: args => args.limit === 1
      ? new Promise(resolve => probes.push(resolve)) : Promise.resolve({ ok: true }),
    chatSendCorrelated: (host, session, text, requestId, optimisticId) => new Promise((resolve, reject) =>
      sends.push({ target: [host, session, text, requestId, optimisticId], resolve, reject })),
    chatSendReceipt: async () => ({ ok: false, error: 'unavailable' }),
  } });
  await settle(); app.open('fixture:a'); await settle();
  app.store.sendTurn('fixture:a', 'Synthetic lost message');
  await settle();
  assert.equal(sends.length, 1);

  connection = { epoch: 1, open: false };
  app.disconnect({ epoch: 1 });
  // The store accepts only the page's own Error, as web_cc raises it.
  sends[0].reject(Object.assign(new app.window.Error('pentacle web host connection lost'),
    { code: 'pentacle_web_host_connection_lost', webEpoch: 1 }));
  await settle();
  connection = { epoch: 2, open: true };
  app.reconnect({ epoch: 2 });
  await settle();
  assert.equal(sends.length, 1, 'a connected snapshot alone does not send');
  probes[0]({ ok: false, error: 'Stream disconnected' });
  await settle();
  assert.equal(sends.length, 1, 'no send while the daemon does not answer a read');

  app.frame({ connected: true });
  await settle();
  probes[1]({ ok: true });
  await settle();
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[1].target, sends[0].target, 'the same message under the same identities');

  const thread = () => app.$('[data-pane=chat] .thread-inner');
  assert.match(thread().querySelector('.slot-chat-send-status').textContent, /^\W*sending/i);
  assert.equal(thread().querySelector('.slot-chat-send-retry'), null, 'nothing offers to send it a third time');

  app.frame({ type: 'chat.event', event: { stream_id: 'fixture:a', host: 'fixture', session_name: 'a', provider: 'claude',
    kind: 'USER', daemon_seq: 1, timestamp: new Date().toISOString(), text: 'Synthetic lost message',
    optimistic_id: sends[0].target[4], request_id: sends[0].target[3],
    raw: { receipt_state: 'landed', receipt_delivery: 'landed' } } });
  sends[1].resolve({ ok: true });
  await settle();
  assert.equal(thread().textContent.split('Synthetic lost message').length - 1, 1, 'one row for the one message');
  assert.equal(sends.length, 2);
});

test('a send whose answer the daemon link lost is settled by its receipt after a restart, without a second send', async t => {
  const sends = [], asked = [];
  let receipt = () => ({ ok: false, error: 'Stream disconnected' });
  const app = openApp(t, { sessions: [assistant, chat('a')], cc: {
    requestStreamEvents: async () => ({ ok: true }),
    chatSendCorrelated: (host, session, text, requestId) => new Promise((resolve, reject) =>
      sends.push({ requestId, reject })),
    chatSendReceipt: async (streamId, requestId) => { asked.push([streamId, requestId]); return receipt(streamId, requestId); },
  } });
  await settle(); app.open('fixture:a'); await settle();
  app.store.sendTurn('fixture:a', 'Synthetic unanswered message');
  await settle();
  app.frame({ connected: false });
  sends[0].reject(new app.window.Error('Stream disconnected'));
  await settle();
  const caption = () => app.$('[data-pane=chat] .slot-chat-send-status')?.textContent;
  assert.match(caption(), /sending/i);

  receipt = (streamId, requestId) => ({ ok: true, found: true,
    receipts: [{ to_stream_id: streamId, request_id: requestId, state: 'landed' }] });
  const before = asked.length;
  app.frame({ type: '__reconnect', generation: 0, next_generation: 1, daemon_restarted: true });
  app.frame({ connected: true });
  await settle();
  assert.ok(asked.length > before, 'the restarted daemon is asked about the send');
  assert.deepEqual(asked.at(-1), ['fixture:a', sends[0].requestId]);
  assert.equal(sends.length, 1);
  assert.match(caption(), /Sent/);
});
