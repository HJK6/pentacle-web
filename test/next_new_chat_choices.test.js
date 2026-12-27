'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createNewChatForm, mountNewChatForm } = require('../renderer/next/new_chat');

const account = (provider, alias, extra = {}) => ({ host: 'host-a', provider, alias,
  active: true, enabled: true, health: 'healthy', ...extra });

function catalog({ accounts, defaults = [] } = {}) {
  const efforts = { efforts: ['low', 'medium', 'high'] };
  return {
    catalog_version: 'fixture-v1',
    profiles: { desktop_manual: { codex: ['gpt-b', 'high'], claude: ['claude-b', 'high'] } },
    models: { codex: { 'gpt-a': efforts, 'gpt-b': efforts, 'gpt-c': efforts },
      claude: { 'claude-b': efforts } },
    account_status: {
      accounts: accounts || [account('codex', 'primary'), account('codex', 'spare'),
        account('claude', 'primary'), account('claude', 'spare')],
      defaults: [{ host: 'host-a', provider: 'codex', alias: 'primary' }, ...defaults],
    },
  };
}

function open(input = catalog(), extra = {}) {
  const requests = [];
  const form = createNewChatForm({ catalog: input, machineOptions: ['host-a'],
    spawn: async request => { requests.push(request); return { ok: false, code: 'spawn_refused', error: 'refused' }; }, ...extra });
  return { form, requests, send: async () => { await form.start(); return requests.at(-1); } };
}

test('the models offered keep the order the host advertises them in', () => {
  const input = catalog();
  input.available_models = { codex: { 'gpt-c': { efforts: ['high'] }, 'gpt-a': { efforts: ['high'] },
    'gpt-new': { efforts: ['high'] } } };
  const { form } = open(input);
  form.select('provider', 'codex');
  assert.deepEqual(form.getChoices().models, ['gpt-c', 'gpt-a', 'gpt-new']);
});

test('a usual effort the chosen model does not have falls back to its first effort', () => {
  const input = catalog();
  input.models.codex['gpt-a'] = { efforts: ['low', 'medium'] };
  const { form } = open(input);
  form.select('provider', 'codex');
  form.select('model', 'gpt-a');
  assert.equal(form.getState().effort, 'low');
});

test('a picked account survives model and effort changes and is named on the start', async () => {
  const { form, send } = open();
  form.select('provider', 'codex');
  form.select('model', 'gpt-a');
  form.select('account', 'spare');
  form.select('model', 'gpt-c');
  form.select('effort', 'low');
  assert.equal(form.getState().account, 'spare');
  assert.deepEqual([(await send()).account, form.getState().model], ['spare', 'gpt-c']);
});

test('going back to the usual account sends no account', async () => {
  const { form, send } = open();
  form.select('provider', 'codex');
  form.select('model', 'gpt-a');
  form.select('account', 'spare');
  form.select('account', 'primary');
  form.select('effort', 'medium');
  const request = await send();
  assert.equal(request.effort, 'medium');
  assert.equal(Object.hasOwn(request, 'account'), false);
});

test('a usual account that is not healthy is never replaced by another one', async () => {
  const { form, send } = open(catalog({ accounts: [account('codex', 'primary', { health: 'auth_unhealthy' }), account('codex', 'spare')] }));
  form.select('provider', 'codex');
  form.select('model', 'gpt-a');
  assert.deepEqual(form.getChoices().accounts, [{ id: 'spare', label: 'spare' }]);
  assert.equal(form.getState().account, null);
  assert.equal(Object.hasOwn(await send(), 'account'), false);
});

test('a restricted usual account reached by changing provider is named on the start', async () => {
  const { form, send } = open(catalog({
    accounts: [account('codex', 'primary'), account('claude', 'primary'),
      account('claude', 'spare', { pool_ineligible: 'account_pool_blocked' })],
    defaults: [{ host: 'host-a', provider: 'claude', alias: 'spare' }],
  }));
  form.select('provider', 'codex');
  form.select('provider', 'claude');
  form.select('model', 'claude-b');
  assert.equal((await send()).account, 'spare');
});

test('account buttons show the configured label without its email domain', () => {
  const { window } = new JSDOM('<main></main>');
  const root = window.document.querySelector('main');
  const view = mountNewChatForm(root, { catalog: catalog(), machineOptions: ['host-a'],
    accountLabels: { claude: { primary: 'first@example.invalid', spare: 'second' } } });
  view.select('provider', 'claude');
  assert.deepEqual([...root.querySelectorAll('[data-set=account]')].map(node => [node.dataset.val, node.textContent]),
    [['primary', 'first'], ['spare', 'second']]);
  view.destroy();
});

test('with no eligible account there is no account row, and the chat can still start', async () => {
  const { window } = new JSDOM('<main></main>');
  const root = window.document.querySelector('main');
  const requests = [];
  const view = mountNewChatForm(root, { catalog: catalog({ accounts: [] }), machineOptions: ['host-a'],
    spawn: async request => { requests.push(request); return { ok: false }; } });
  view.select('provider', 'codex');
  view.select('model', 'gpt-a');
  assert.equal(root.querySelector('[data-set=account]'), null);
  assert.deepEqual([...root.querySelectorAll('.slabel')].map(node => node.textContent).filter(text => text === 'Account'), []);
  assert.equal(root.querySelector('[data-testid=start-chat]').disabled, false);
  await view.start();
  assert.equal(Object.hasOwn(requests[0], 'account'), false);
  view.destroy();
});
