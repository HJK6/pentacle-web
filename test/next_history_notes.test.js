'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, settle } = require('./helpers/next_real_shell');

const note = (seq, type) => ({
  stream_id: assistant.stream_id, host: assistant.host, session_name: assistant.session_name,
  kind: 'ASSIST_TEXT', provider: 'composite', daemon_seq: seq, message_id: `publication:note-${seq}`,
  timestamp: `2026-01-01T00:00:0${seq}Z`, text: `Synthetic ${type} note ${seq}`, note_type: type,
  ref: 'message:synthetic-trigger', raw: { assistant_composite: true },
});

test('the assistant\'s notes are read on load and after a daemon reconnect, and each shows once', async t => {
  const reads = [];
  const app = openApp(t, {
    sessions: [assistant],
    cc: { requestStreamEvents: args => new Promise(resolve => reads.push({ args, resolve })) },
  });
  const shown = event => app.$('[data-pane=assistant] .thread-inner').textContent.split(event.text).length - 1;
  const history = events => app.frame({ type: 'stream_events', stream_id: assistant.stream_id, events });
  const first = note(1, 'relay'), second = note(2, 'problem');
  await settle();
  assert.equal(reads.length, 1, 'a session list with no events still reads the history');
  assert.equal(reads[0].args.streamId, assistant.stream_id);
  history([first]);
  reads[0].resolve({ ok: true, received: 1, nextBeforeDaemonSeq: 1 });
  await settle();
  assert.equal(shown(first), 1);

  app.frame({ type: '__reconnect', generation: 1, next_generation: 2 });
  await settle();
  assert.equal(reads.length, 2, 'the reconnect reads the history again');
  app.frame({ type: 'chat.event', event: second });
  app.frame({ type: 'chat.event', event: second });
  history([first, second]);
  reads[1].resolve({ ok: true, received: 2, nextBeforeDaemonSeq: 1 });
  await settle();
  assert.equal(shown(first), 1);
  assert.equal(shown(second), 1);
});
