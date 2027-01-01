'use strict';
// The new web lists and mounts the host catalog's private web-adapter boards.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHostedDashboards, catalogEntries } = require('../renderer/next/hosted_dashboards');
const { dashboardChoices } = require('../renderer/next/dashboard_choices');

const catalog = {
  catalog_version: '0.0.1+test',
  boards: [
    { id: 'board-a', name: 'Board A', kind: 'web-adapter', web: { script: 'web/board-a.js', sha256: 'a'.repeat(64) } },
    { id: 'view-b', name: 'View B', kind: 'hosted-view', hosted: { url: 'https://b.example-tailnet.ts.net:8444/' } },
    { id: 'board-hidden', name: 'Hidden', kind: 'web-adapter', visible: false, web: { script: 'web/h.js', sha256: 'b'.repeat(64) } },
    { id: 'report-c', name: 'Report C', kind: 'report' },
    { id: 'board-d', name: 'Board D', kind: 'web-adapter', actions: ['assetList'], web: { script: 'web/board-d.js', sha256: 'c'.repeat(64) } },
    { id: 'board-classic', name: 'Classic only', kind: 'web-adapter', actions: ['lanes', 'navigate'], web: { script: 'web/e.js', sha256: 'd'.repeat(64) } },
  ],
};

test('catalog entries are the visible hosted views and the web adapters the new web can host, in catalog order', () => {
  assert.deepEqual(catalogEntries(catalog).map(entry => [entry.id, entry.kind]),
    [['board-a', 'web-adapter'], ['view-b', 'hosted-view'], ['board-d', 'web-adapter']]);
});

test('the menu lists Design and Atrium, then the catalog boards, with adapter slots', () => {
  const rows = dashboardChoices(1440, 'adapter:board-d', { hosted: { entries: catalogEntries(catalog), failed: false } });
  assert.deepEqual(rows.map(row => row.name), ['Design', 'Atrium', 'Board A', 'View B', 'Board D']);
  assert.deepEqual(rows.map(row => row.adapterId ?? row.hostedId ?? null), [null, null, 'board-a', 'view-b', 'board-d']);
  assert.deepEqual(rows.filter(row => row.active).map(row => row.name), ['Board D']);
});

function fakeLoader() {
  const mounts = [], unmounts = [];
  return {
    mounts, unmounts,
    refresh: async () => ({ status: 'ready', catalog }),
    merge(result, builtins, dependencies) {
      assert.deepEqual(builtins, []);
      return { errors: [], boards: result.catalog.boards.filter(board => board.visible !== false).map(board => ({
        ...board,
        mount: (container, ctx) => { mounts.push([board.id, ctx]); container.dataset.boardState = 'ready'; return { id: board.id }; },
        unmount: refs => unmounts.push(refs.id),
      })) };
    },
  };
}

test('an adapter mounts through the shared loader with its private API base, and unmounts', async () => {
  const loader = fakeLoader();
  const hosted = createHostedDashboards({ specId: 'spec', loader });
  await hosted.read();
  const container = { dataset: {}, textContent: '' };
  const refs = hosted.mountAdapter('board-d', container, { mode: 'interactive', width: 900 });
  assert.equal(container.dataset.boardState, 'ready');
  assert.equal(loader.mounts.length, 1);
  assert.equal(loader.mounts[0][0], 'board-d');
  assert.equal(loader.mounts[0][1].apiBase, '/dashboards/private-api/board-d/');
  assert.equal(loader.mounts[0][1].mode, 'interactive');
  hosted.unmountAdapter(refs);
  assert.deepEqual(loader.unmounts, ['board-d']);
});

test('an adapter that is not in the catalog stays unavailable and mounts nothing', async () => {
  const loader = fakeLoader();
  const hosted = createHostedDashboards({ specId: 'spec', loader });
  await hosted.read();
  for (const id of ['board-hidden', 'view-b', 'missing', 'board-classic']) {
    const container = { dataset: {}, textContent: '' };
    hosted.unmountAdapter(hosted.mountAdapter(id, container, {}));
    assert.equal(container.dataset.boardState, 'unavailable', id);
  }
  assert.deepEqual(loader.mounts, []);
});

test('Web adapters and the pinned daemon allow exactly the same host actions', () => {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const path = require('node:path');
  const services = path.resolve(require('./daemon-fixtures.cjs'), '../../..');
  const actions = JSON.parse(execFileSync(process.env.PENTACLE_PYTHON || 'python3', ['-I', '-c',
    'import sys, json; sys.path.insert(0, sys.argv[1]); from _shared.asset_schema import NEXT_WEB_HOST_ACTIONS; print(json.dumps(sorted(NEXT_WEB_HOST_ACTIONS)))',
    services], { encoding: 'utf8' }));
  const source = fs.readFileSync(require.resolve('../renderer/next/hosted_dashboards'), 'utf8');
  const match = /const NEXT_ACTIONS = new Set\(\[([^\]]*)\]\)/.exec(source);
  assert.ok(match);
  assert.deepEqual([...match[1].matchAll(/'([A-Za-z]+)'/g)].map(m => m[1]).sort(), actions);
});
