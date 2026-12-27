'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

test('the chat list puts the latest activity first and chats with no time last', async t => {
  const rows = [
    chat('old', { last_event_at: '2026-07-29T01:00:00Z', working: true }),
    chat('never'),
    chat('newer', { last_event_at: '2026-07-29T05:00:00Z' }),
    chat('active', { last_event_at: '2026-07-29T00:00:00Z', last_activity: '2026-07-29T09:00:00Z' }),
  ];
  const app = openApp(t, { sessions: [assistant, ...rows] });
  await settle(); app.open('fixture:never'); await settle();
  app.$('[data-pane=chat] .next-chat-title').click();
  const names = () => app.$$('.popover .next-chat-name').map(node => node.textContent);
  assert.deepEqual(names(), ['active', 'newer', 'old', 'never'], 'a working chat is not lifted above newer ones');
  app.frame({ type: 'session.inventory', sessions: [assistant,
    { ...rows[0], last_event_at: '2026-07-29T10:00:00Z' }, ...rows.slice(1)] });
  await settle();
  assert.deepEqual(names(), ['old', 'active', 'newer', 'never']);
});
