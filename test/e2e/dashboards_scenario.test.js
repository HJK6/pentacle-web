'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startModelerFixture } = require('./lib/modeler_fixture_server');
const { writeProfile } = require('./web_gate');
const { bind } = require('./lib/daemon_checkout');

const fixtureUrl = 'http://127.0.0.1:9031/modeler_viewer.html';

test('hosted dashboard fixture closes cleanly after an upgraded upstream socket resets', { timeout: 5000 }, async t => {
  const http = require('node:http');
  const tls = require('node:tls');
  const { startHostedModelerFixture } = require('./lib/hosted_modeler_fixture');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hosted-proxy-reset-'));
  const upstream = http.createServer();
  let upgraded;
  upstream.on('upgrade', (_request, socket) => {
    upgraded = socket;
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  let fixture, client;
  t.after(async () => {
    client?.destroy(); upgraded?.destroy(); await fixture?.close();
    await new Promise(resolve => upstream.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fixture = await startHostedModelerFixture(dir, () => upstream.address().port);
  let response = '';
  client = tls.connect({ host: '127.0.0.1', port: Number(new URL(fixture.origin).port), rejectUnauthorized: false }, () => {
    client.write('GET /ws HTTP/1.1\r\nHost: pentacle.example.ts.net\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  });
  client.on('error', () => client.destroy());
  client.on('data', chunk => {
    response += chunk.toString();
    if (response.includes('\r\n\r\n')) upgraded.resetAndDestroy();
  });
  await new Promise(resolve => client.once('close', resolve));
  assert.match(response, /^HTTP\/1\.1 101 /);
});

test('hermetic profile enables dashboards and uses catalog membership without a Modeler profile override', t => {
  // require() caches by real path; macOS tmpdir is a symlink, so resolve it before
  // evicting the cache entry or the second read returns the stale profile.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-profile-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function read(catalog) {
    const profile = writeProfile(dir, 19031, fixtureUrl, catalog);
    delete require.cache[profile]; return require(profile);
  }
  const off = read(null);
  assert.equal(off.features.dashboards, true); assert.equal(off.dashboards?.modeler3d?.url, undefined);
  assert.equal(off.dashboardHub.url, fixtureUrl);
  const on = read({ specId: 'example__catalog', root: '/scratch/catalog' });
  assert.equal(on.dashboards.catalogSpecId, 'example__catalog');
  assert.equal(on.dashboards.catalogRoot, '/scratch/catalog');
  assert.equal(on.dashboards.modeler3d, undefined);
  assert.equal(read(null).dashboards?.catalogSpecId, undefined);
  const modules = [{ id: 'fixture-board', path: '/scratch/module.cjs', options: {} }];
  assert.deepEqual(read({ specId: 'example__catalog', root: '/scratch/catalog', serverModules: modules }).dashboards.serverModules, modules);
  assert.equal(on.dashboards.serverModules, undefined);
});

test('viewer server binds loopback and serves only the actual self-contained fixture', async t => {
  const fixture = await startModelerFixture(); t.after(() => fixture.close());
  const url = new URL(fixture.url); assert.equal(url.hostname, '127.0.0.1');
  const response = await fetch(url);
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/html/);
  assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, 'fixtures/modeler_viewer.html'), 'utf8'));
  assert.equal((await fetch(new URL('/unknown', url))).status, 404);
});

test('default gate catalog seeds both versions through the production HTTPS validator', t => {
  bind(process.env.WEB_GATE_DAEMON);
  const catalogFixtures = require('./lib/dashboard_catalog_fixture');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-catalog-seed-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const fixture = catalogFixtures.buildCatalogFixture(scratch);
  assert.equal(fixture.versions.length, 2);
  for (let index = 0; index < fixture.versions.length; index++) {
    const hosted = fixture.versions[index].catalog.boards.find(board => board.kind === 'hosted-view');
    assert.equal(new URL(hosted.hosted.url).protocol, 'https:');
    const result = catalogFixtures.publishCatalog(fixture, {
      python: process.env.PENTACLE_PYTHON || 'python3', assetsDb: path.join(scratch, 'assets.db'), scratch,
    }, index);
    assert.equal(result.asset_id, 'dashboard-catalog');
  }
});
