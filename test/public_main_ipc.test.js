'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createCcHandlers, createCollector } = require('../main/cc_handlers');
const root = path.resolve(require('./daemon-fixtures.cjs'), '../../../..');
function harness(client, config = {}) {
  const collector = createCollector();
  createCcHandlers({ CONFIG: config, chatStreamClient: client, harness: true }).register(collector);
  const invoke = (name, ...args) => collector.table[name].handler({ sender: { id: 1 } }, ...args);
  invoke.has = name => Object.hasOwn(collector.table, name);
  return invoke;
}
test('real shared handler returns the renderer catalog and preserves spawn host and tuple', async () => {
  const calls = [];
  const catalog = { profiles: { desktop_manual: {} }, catalog_version: 'public-v1' };
  const session = { stream_id: 'workstation:s1', host: 'workstation', session_name: 's1', requested_launch_tuple: { provider: 'claude' } };
  const invoke = harness({ getSpawnCatalog: async () => catalog, spawnSession: async (value) => { calls.push(value); return session; } });
  const catalogResult = await invoke('chat-stream:spawn-catalog');
  assert.equal(catalogResult.ok, true);
  assert.equal(catalogResult.catalog, catalog);
  const result = await invoke('chat-stream:spawn', { hostId: 'workstation', provider: 'claude', model: 'opus', effort: 'high', spawnProfile: 'desktop_manual', catalogVersion: 'public-v1' });
  assert.equal(result.session, session);
  assert.equal(result.requested, session.requested_launch_tuple);
  assert.equal(result.streamId, session.stream_id);
  assert.equal(calls[0].host, 'workstation');
  assert.equal(calls[0].catalogVersion, 'public-v1');
});
test('real account status enriches the catalog without mutating its source', async () => {
  const catalog = { profiles: { desktop_manual: {} }, catalog_version: 'public-v1' };
  const accounts = { accounts: [{ provider: 'codex', host: 'workstation', alias: 'spare' }] };
  const invoke = harness({ getSpawnCatalog: async () => catalog, getProviderAccounts: async () => accounts });
  const result = await invoke('chat-stream:spawn-catalog');
  assert.equal(result.ok, true);
  assert.notEqual(result.catalog, catalog);
  assert.equal(result.catalog.account_status, accounts);
  assert.equal(Object.hasOwn(catalog, 'account_status'), false);
});
test('an unavailable account lookup preserves the legacy catalog object', async () => {
  const catalog = { profiles: { desktop_manual: {} }, catalog_version: 'public-v1' };
  const invoke = harness({ getSpawnCatalog: async () => catalog,
    getProviderAccounts: async () => { throw new Error('fixture unavailable'); } });
  const result = await invoke('chat-stream:spawn-catalog');
  assert.equal(result.ok, true);
  assert.equal(result.catalog, catalog);
});
test('account inventory authorization failures remain visible to the picker', async () => {
  const invoke = harness({ getSpawnCatalog: async () => ({ profiles: { desktop_manual: {} } }),
    getProviderAccounts: async () => { throw { type: 'account.error',
      error_code: 'account_control_unauthorized', error: 'account_control_unauthorized' }; } });
  const result = await invoke('chat-stream:spawn-catalog');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'account_control_unauthorized');
  assert.equal(result.error, 'account_control_unauthorized');
});
test('New Chat IPC carries the explicit account on the ordinary spawn verb', async () => {
  const streamClient = require('../main/chat_stream_client');
  const requests = [];
  const client = {
    spawnSession: streamClient.spawnSession,
    async sendCommand(payload) { requests.push(payload); return { stream_id: 'fixture:chat' }; },
  };
  const invoke = harness(client);
  const request = {
    hostId: 'fixture-host', provider: 'claude', account: 'restricted',
    model: 'claude-fixture', effort: 'high', spawnProfile: 'desktop_manual',
    catalogVersion: 'fixture', resolutionSource: 'explicit_override',
  };
  assert.equal((await invoke('chat-stream:spawn', request)).ok, true);
  assert.equal(invoke.has('chat-stream:spawn-manual'), false);
  assert.deepEqual(requests.map(payload => [payload.type, payload.account]), [['spawn', 'restricted']]);
});

test('signed operator RPC inventory reaches the real account picker', async () => {
  const os = require('node:os');
  const { promisify } = require('node:util');
  const execFile = promisify(require('node:child_process').execFile);
  const { JSDOM } = require('jsdom');
  const client = require('../main/chat_stream_client');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'picker-rpc-'));
  try {
    const requestPath = path.join(scratch, 'request.json');
    const responsePath = path.join(scratch, 'response.json');
    const accountLabels = { codex: { primary: 'primary-user', spare: 'spare-user' } };
    const invoke = harness({ getSpawnCatalog: async () => ({ profiles: { desktop_manual: {} } }),
      getProviderAccounts: () => client.getProviderAccounts.call({
        async sendCommand(request, prefix) {
          assert.equal(prefix, 'account');
          fs.writeFileSync(requestPath, JSON.stringify(request));
          await execFile(process.env.PENTACLE_PYTHON || 'python3', ['-m', 'pytest', '-p', 'no:cacheprovider',
            'services/chat-stream-v2/tests/test_operator_picker_inventory.py', '-q',
            '--basetemp', path.join(scratch, 'pytest')], {
            cwd: root, timeout: 20000,
            env: { ...process.env, PENTACLE_TEST_PICKER_REQUEST: requestPath,
              PENTACLE_TEST_PICKER_RESPONSE: responsePath },
          });
          return JSON.parse(fs.readFileSync(responsePath, 'utf8'));
        },
      }) }, { chatStream: { accountLabels } });
    const result = await invoke('chat-stream:spawn-catalog');
    assert.equal(result.ok, true, result.error);
    const { mountNewChatForm } = require('../renderer/next/new_chat');
    const config = await invoke('get-config');
    for (const labels of [undefined, config.chatStream.accountLabels]) {
      const dom = new JSDOM('<main></main>');
      const element = dom.window.document.querySelector('main');
      const view = mountNewChatForm(element, {
        catalog: { ...result.catalog, profiles: { desktop_manual: { codex: ['fixture-model', 'high'] } },
          models: { codex: { 'fixture-model': { efforts: ['high'] } } } },
        machineOptions: ['fixture-host'], accountLabels: labels,
      });
      try {
        view.select('provider', 'codex');
        const accounts = [...element.querySelectorAll('[data-set=account]')];
        assert.deepEqual(accounts.map(node => node.dataset.val), ['primary', 'spare']);
        assert.equal(view.getState().account, 'primary');
        assert.ok(accounts.every(node => !node.disabled));
        assert.deepEqual(accounts.map(node => node.textContent), labels
          ? ['primary-user', 'spare-user'] : ['primary', 'spare']);
      } finally { view.destroy(); dom.window.close(); }
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
test('real main forwards send correlations and reports disconnected failures without synthetic events', async () => {
  let sent;
  const invoke = harness({ sendMessage: async (value) => { sent = value; throw new Error('Stream disconnected'); } });
  const result = await invoke('chat-stream:send', 'custom-host', 'session', 'hello', 'request-1', 'optimistic-1', [{ blob_sha: 'x' }]);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Stream disconnected');
  assert.equal(result.event, undefined);
  assert.equal(sent.host, 'custom-host');
  assert.equal(sent.requestId, 'request-1');
  assert.equal(sent.optimisticId, 'optimistic-1');
  assert.equal(sent.attachments[0].blob_sha, 'x');
});
test('renderer config retains feature and transport settings without credential material', async () => {
  const invoke = harness({}, { features: { chatUi: true }, chatStream: { url: 'ws://localhost:7777', hosts: ['workstation'], token: 'private', tokenPath: '/private/credential' } });
  const result = await invoke('get-config');
  assert.equal(result.features.chatUi, true);
  assert.equal(result.chatStream.token, undefined);
  assert.equal(result.chatStream.tokenPath, undefined);
  assert.deepEqual(result.hostIds, ['workstation']);
});
