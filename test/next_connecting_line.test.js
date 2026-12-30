'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function open(t, connected = true, error) {
  const sessions = [assistant, chat('a', { working: true })];
  const app = openApp(t, { sessions, cc: { webConnectionState: () => ({ epoch: 1, open: true }),
    getChatStreamState: async () => ({ connected, ...(error && { error }), sessions, events: [] }) } });
  await settle(); app.open('fixture:a'); await settle();
  const line = pane => { const row = app.$(`[data-pane=${pane}] .next-working`); return row.hidden ? '' : row.textContent; };
  return Object.assign(app, { line });
}

for (const gone of ['service', 'Web host']) test(`with the ${gone} gone the line says Connecting… and no working time counts on`, async t => {
  const app = await open(t);
  assert.match(app.line('chat'), /^Working/); assert.equal(app.line('assistant'), '');
  if (gone === 'service') app.frame({ connected: false }); else app.disconnect({ epoch: 1 });
  await settle();
  assert.match(app.line('chat'), /^Working/, 'a short drop passes unseen'); assert.equal(app.line('assistant'), '');
  await pause(2200);
  for (const pane of ['chat', 'assistant']) assert.equal(app.line(pane), 'Connecting…');
  if (gone === 'service') app.frame({ connected: true }); else app.reconnect({ epoch: 2 });
  await settle();
  assert.match(app.line('chat'), /^Working/); assert.equal(app.line('assistant'), '');
});

test('a page loaded while the service is away says so too, but not beside Update Pentacle', async t => {
  const away = await open(t, false), old = await open(t, false, 'daemon_too_old');
  assert.equal(away.line('assistant'), '');
  await pause(2200);
  assert.equal(away.line('assistant'), 'Connecting…');
  assert.equal(old.$('.version-notice').hidden, false); assert.doesNotMatch(old.line('assistant'), /Connecting/);
});
