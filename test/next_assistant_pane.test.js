'use strict';

// The current app booted with an assistant of its own: its name, where a send goes and where the reply lands.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, chat, settle } = require('./helpers/next_real_shell');

const own = { stream_id: 'fixture:assistant', host: 'fixture', session_name: 'assistant', title: 'Assistant',
  display_name: 'Assistant', assistant_display_name: 'Nova', visibility: 'visible',
  session_kind: 'assistant_composite', provider: 'composite' };

test('an own assistant is shown under its own name, takes the send itself and shows its reply', async t => {
  const sent = [];
  const app = openApp(t, { sessions: [own, chat('backend')], cc: {
    chatSendCorrelated: async (...args) => { sent.push(args); return { ok: true }; },
  } });
  await settle();
  const pane = app.$('[data-pane=assistant]');
  assert.equal(pane.hidden, false);
  assert.equal(app.$('[data-pane=assistant] .assistant-head > span').textContent, 'Nova');
  assert.ok(app.$('[aria-label=Nova]'), 'the rail control carries the name');

  const input = app.$('[data-pane=assistant] [data-next-message]');
  input.value = 'Hello from a new assistant';
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }));
  app.$('[data-pane=assistant] [data-next-send]').click();
  await settle();
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0][2], sent[0][6].stream_id], ['Hello from a new assistant', own.stream_id]);

  app.frame({ type: 'chat.event', event: { daemon_seq: 5, host: 'fixture', provider: 'composite', session_id: 'assistant',
    session_name: 'assistant', stream_id: own.stream_id, timestamp: new Date().toISOString(), kind: 'ASSIST_TEXT',
    text: 'Nova: Hello from a new assistant' } });
  await settle();
  assert.ok(pane.querySelector('.thread').textContent.includes('Nova: Hello from a new assistant'));
});
