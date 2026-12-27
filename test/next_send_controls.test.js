'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

test('the message box offers one Send, and only an agent chat offers Send now on a queued row', async t => {
  const queues = { queued_send_now: true };
  const sessions = [{ ...assistant, session_generation: 'generation-assistant', capabilities: queues }, chat('a', { capabilities: queues })];
  const sent = [];
  const app = openApp(t, { sessions, cc: {
    chatSendCorrelated: async (...args) => { sent.push(args); return { ok: true, provider_queued: true }; },
    chatQueuedSendNow: async () => ({ ok: true }),
  } });
  await settle(); app.open('fixture:a'); await settle();
  const controls = pane => app.$$(`[data-pane=${pane}] .next-composer button:not([hidden])`)
    .filter(button => !button.closest('[hidden]')).map(button => button.getAttribute('aria-label'));
  for (const pane of ['chat', 'assistant']) {
    const input = app.$(`[data-pane=${pane}] [data-next-message]`);
    input.value = `Fixture message to ${pane}`;
    input.dispatchEvent(new app.window.Event('input', { bubbles: true }));
    assert.deepEqual(controls(pane), ['Attach', 'Send message'], pane);
    app.$(`[data-pane=${pane}] [data-next-send]`).click();
    await settle();
  }
  assert.equal(sent.length, 2, 'one press sends one message, nothing is chosen in between');

  const row = pane => app.$(`[data-pane=${pane}] .thread-inner`);
  for (const pane of ['chat', 'assistant']) assert.match(row(pane).textContent, new RegExp(`Fixture message to ${pane}`));
  assert.equal(row('chat').querySelectorAll('.slot-chat-send-now').length, 1);
  assert.equal(row('assistant').querySelectorAll('.slot-chat-send-now').length, 0, 'the Assistant has no queue to jump');
});
