'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { actions, validateCatalog } = require('../renderer/dashboards/catalog_loader.js');
const { catalogEntries } = require('../renderer/next/hosted_dashboards');

function catalog(grants) {
  return {
    schema_version: 1, catalog_version: '1.0.0', requires: { host_api: 2 },
    package: { repo: 'example/boards', commit: 'a'.repeat(40) },
    boards: [{ id: 'example-board', name: 'Example', kind: 'web-adapter',
      web: { script: 'web/example.js', sha256: 'b'.repeat(64) },
      ...(grants === undefined ? {} : { actions: grants }) }],
  };
}

const capabilities = ['household', 'assistantState', 'assetList', 'assetGet'];
for (let mask = 0; mask < 16; mask++) {
  const grants = capabilities.filter((_, index) => mask & (1 << index));
  test('Web catalog grants ' + (grants.join(', ') || 'none'), async () => {
    const input = catalog(grants);
    const original = JSON.stringify(input);
    const entries = catalogEntries(validateCatalog(input));
    assert.deepEqual(entries.map(row => row.id), grants.includes('household') || grants.includes('assistantState')
      ? [] : ['example-board']);
    assert.equal(JSON.stringify(input), original, 'filtering leaves the board descriptor intact');

    const calls = [], denied = [], reply = { ok: true };
    const cc = Object.fromEntries(capabilities.map(name => [name, params => {
      calls.push([name, params]);
      return reply;
    }]));
    const api = actions(input.boards[0], cc, (_, detail) => denied.push(detail.action));
    assert.deepEqual(Object.keys(api).sort(), ['assetGet', 'assetList', 'lanes', 'navigate']);
    const params = { spec_id: 'example__board' };
    for (const name of ['assetList', 'assetGet', 'lanes', 'navigate']) {
      const pending = api[name](params);
      assert.equal(typeof pending.then, 'function');
      if (grants.includes(name)) assert.equal(await pending, reply);
      else assert.deepEqual(await pending, { ok: false, error: 'action_not_allowed' });
    }
    assert.deepEqual(calls, grants.filter(name => name.startsWith('asset')).map(name => [name, params]));
    assert.deepEqual(denied, ['assetList', 'assetGet', 'lanes', 'navigate'].filter(name => !grants.includes(name)));
  });
}

test('absent grants allow no reads and malformed grants fail catalog validation', async () => {
  const entry = validateCatalog(catalog()).boards[0];
  const api = actions(entry, { assetGet: () => assert.fail('ungranted read') }, () => {});
  assert.equal((await api.assetGet({})).error, 'action_not_allowed');
  for (const value of [null, 'household', { household: true }, ['unknownAction']]) {
    assert.throws(() => validateCatalog(catalog(value)), /actions/);
  }
});

test('bridge errors propagate unchanged and a descriptor edit cannot widen captured grants', async () => {
  const entry = validateCatalog(catalog(['assetList'])).boards[0];
  const error = new Error('synthetic failure');
  const cc = { assetList: async () => { throw error; }, assetGet: async () => 'granted' };
  const api = actions(entry, cc, () => {});
  await assert.rejects(api.assetList({}), actual => actual === error);
  entry.actions.push('assetGet');
  assert.equal((await api.assetGet({})).error, 'action_not_allowed');
  assert.equal(await actions(entry, cc).assetGet({}), 'granted');
});
