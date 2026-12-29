'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');

const catalog = { catalog_version: 'fixture-v1', profiles: { desktop_manual: { codex: ['gpt-a', 'high'] } },
  models: { codex: { 'gpt-a': { efforts: ['high'] } } } };

// Opens New chat in the card holding `streamId`, as the card's title switcher does.
async function openNewChat(app, streamId) {
  app.open(streamId);
  await settle();
  const card = app.$(`.chat-card:not([hidden]) .thread-inner[data-stream-id="${streamId}"]`).closest('.chat-card');
  card.querySelector('.next-chat-title').click();
  app.$('.popover [aria-label="New chat"]').click();
  await settle();
  return card;
}

test('New chat says it is loading, shows why the catalog failed, and asks again when opened anew', async t => {
  let answer, asked = 0;
  const app = openApp(t, { cc: { chatSpawnCatalog: () => { asked++; return new Promise(resolve => { answer = resolve; }); } } });
  await settle();
  const first = await openNewChat(app, 'fixture:a');
  const form = card => card.querySelector('.new-chat-host');
  assert.equal(form(first).textContent, '');
  assert.ok(form(first).querySelector('.next-ring'));
  answer({ ok: false, error: 'spawn_catalog_get timed out' });
  await settle();
  assert.equal(form(first).textContent, 'spawn_catalog_get timed out');

  first.querySelector('[aria-label=Close]').click();
  await settle();
  const second = await openNewChat(app, 'fixture:b');
  assert.equal(asked, 2);
  answer({ ok: true, catalog });
  await settle();
  assert.ok(form(second).querySelector('[data-set=provider]'));
});

test('a card with a pending start can be closed, and the late reply does not bring it back', async t => {
  let reply;
  const starts = [];
  const app = openApp(t, { cc: {
    chatSpawnCatalog: async () => ({ ok: true, catalog }),
    chatSpawnV2: request => { starts.push(request); return new Promise(resolve => { reply = resolve; }); },
  } });
  await settle();
  const card = await openNewChat(app, 'fixture:a');
  card.querySelector('[data-set=provider]').click();
  card.querySelector('[data-set=model]').click();
  card.querySelector('[data-testid=start-chat]').click();
  assert.equal(card.querySelector('[data-testid=start-chat]').textContent, 'Starting');

  card.querySelector('[aria-label=Close]').click();
  await settle();
  const shown = app.cards();
  assert.ok(!card.querySelector('[data-testid=start-chat]'));
  reply({ ok: true, streamId: 'fixture:late', session: { ...chat('late'), state: 'ready' } });
  await settle();
  assert.deepEqual(app.cards(), shown);
  assert.ok(!app.cards().includes('fixture:late'));
  assert.equal(starts.length, 1);
});

test('after a reconnect the chat list holds chats started during the outage; a status frame keeps it', async t => {
  let listed = [assistant, chat('a')];
  const app = openApp(t, { cc: { getChatStreamState: async () => ({ connected: true, sessions: listed, events: [] }) } });
  await settle();
  app.open('fixture:a');
  await settle();
  const names = async () => {
    app.$('.chat-card:not([hidden]) .next-chat-title').click();
    const rows = app.$$('.popover [data-stream-id]').map(row => row.dataset.streamId).sort();
    app.$('.stage').click();
    return rows;
  };
  assert.deepEqual(await names(), ['fixture:a']);

  app.disconnect({ epoch: 1 });
  listed = [assistant, chat('a'), chat('spawned')];
  app.reconnect({ epoch: 2 });
  await settle();
  assert.deepEqual(await names(), ['fixture:a', 'fixture:spawned']);

  app.frame({ connected: true });
  await settle();
  assert.deepEqual(await names(), ['fixture:a', 'fixture:spawned']);
});
