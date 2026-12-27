'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { verifyAssets } = require('./desktop-probe.cjs');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

test('all static bytes and exactly substituted entry HTML match', async () => {
  const entry = '<head><!--PENTACLE_CONFIG--></head>';
  const config = { title: 'test<value $&' };
  const expected = entry.replace('<!--PENTACLE_CONFIG-->', () => `<script>window.__PENTACLE_CONFIG__=${JSON.stringify(config).replace(/</g, '\\u003c')};</script>`);
  const assets = { 'next/index.html': Buffer.from(entry), 'next/a.css': Buffer.from('a{}') };
  const served = { 'next/index.html': Buffer.from(expected), 'next/a.css': Buffer.from('a{}') };
  const manifest = Object.fromEntries(Object.entries(assets).map(([path, bytes]) => [path, digest(bytes)]));
  const fetch = async path => served[path];
  assert.equal(await verifyAssets(fetch, manifest, assets['next/index.html'], config), true);
  served['next/a.css'] = Buffer.from('changed');
  assert.equal(await verifyAssets(fetch, manifest, assets['next/index.html'], config), false);
  served['next/a.css'] = assets['next/a.css'];
  served['next/index.html'] = assets['next/index.html'];
  assert.equal(await verifyAssets(fetch, manifest, assets['next/index.html'], config), false);
});

test('missing configuration marker cannot pass as an injected entry', async () => {
  const entry = Buffer.from('<head></head>');
  const manifest = { 'next/index.html': digest(entry) };
  assert.equal(await verifyAssets(async () => entry, manifest, entry, {}), false);
});

test('manifest paths cannot escape the asset root', async () => {
  const entry = Buffer.from('<!--PENTACLE_CONFIG-->');
  const config = {};
  const served = Buffer.from(`<script>window.__PENTACLE_CONFIG__=${JSON.stringify(config)};</script>`);
  const manifest = { 'next/index.html': digest(entry), '../outside': digest('x') };
  let escaped = false;
  assert.equal(await verifyAssets(async path => { if (path.startsWith('..')) escaped = true; return path.startsWith('..') ? Buffer.from('x') : served; }, manifest, entry, config), false);
  assert.equal(escaped, false);
  const query = { 'next/index.html': digest(entry), 'next/a.js?alias': digest('x') };
  assert.equal(await verifyAssets(async name => name === 'next/index.html' ? served : Buffer.from('x'), query, entry, config), false);
});

test('private dashboard sample is an allowlisted file with matching bytes', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { findDashboardSample } = require('./desktop-probe.cjs');
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), 'sample-'));
  try {
    fs.mkdirSync(path.join(root, 'v1', 'web'), { recursive: true });
    fs.writeFileSync(path.join(root, 'v1', 'catalog.json'), JSON.stringify({ expected: digest('sample') }));
    fs.writeFileSync(path.join(root, 'v1', 'web', 'sample.js'), 'sample');
    const allowlist = catalog => new Map([['web/sample.js', catalog.expected]]);
    const sample = findDashboardSample(root, allowlist);
    assert.equal(sample.sha256, digest('sample'));
    assert.equal(sample.route, '/dashboards/private/v1/web/sample.js');
    fs.writeFileSync(path.join(root, 'v1', 'web', 'sample.js'), 'changed');
    assert.equal(findDashboardSample(root, allowlist), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an unrelated or incomplete catalog does not hide a valid version', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const { findDashboardSample } = require('./desktop-probe.cjs');
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), 'sample-'));
  try {
    fs.mkdirSync(path.join(root, 'a-incomplete'));
    fs.mkdirSync(path.join(root, 'v1', 'web'), { recursive: true });
    fs.writeFileSync(path.join(root, 'v1', 'catalog.json'), JSON.stringify({ expected: digest('sample') }));
    fs.writeFileSync(path.join(root, 'v1', 'web', 'sample.js'), 'sample');
    assert.equal(findDashboardSample(root, c => new Map([['web/sample.js', c.expected]])).sha256, digest('sample'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reserved dashboard HTML is read through an eligible verified board, never as a file', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const { dashboardEmbedBytes } = require('./desktop-probe.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'board-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'v1', 'web'), { recursive: true });
  const file = path.join(root, 'v1', 'web', 'sample.js');
  fs.writeFileSync(file, 'sample');
  const board = { name: 'Sample', kind: 'web-adapter', web: { script: 'web/sample.js', sha256: digest('sample') } };
  const catalog = { catalog_version: 'v1', schema_version: 1, package: { repo: 'fixture', commit: 'a'.repeat(40) },
    requires: { host_api: 1 }, boards: [
      { ...board, id: 'hidden', visible: false }, { ...board, id: 'actions', actions: ['assetGet'] },
      { ...board, id: 'design' }, { ...board, id: 'retired' }, { ...board, id: 'current' },
    ] };
  fs.writeFileSync(path.join(root, 'v1', 'catalog.json'), JSON.stringify(catalog));
  const seen = [];
  const request = route => {
    seen.push(route);
    return route === '/next/embed/dashboard/current' ? { status: 200, body: Buffer.from('page') } : { status: 404 };
  };
  assert.deepEqual(await dashboardEmbedBytes(root, request), Buffer.from('page'));
  assert.deepEqual(seen, ['/next/dashboard-embed.html', '/next/embed/dashboard/retired', '/next/embed/dashboard/current']);
  await assert.rejects(dashboardEmbedBytes(root, () => ({ status: 200, body: Buffer.from('page') })));
  await assert.rejects(dashboardEmbedBytes(root, () => ({ status: 404 })));
  fs.writeFileSync(file, 'changed');
  await assert.rejects(dashboardEmbedBytes(root, request));
});

test('design digest requires an actual nonempty read-only catalog', () => {
  const { findDesignDigest } = require('./desktop-probe.cjs');
  const make = projects => ({ status: 200, body: Buffer.from(JSON.stringify({ projects })) });
  const expected = digest(JSON.stringify({ projects: [{ id: 'fixture' }] }));
  assert.equal(findDesignDigest(make([{ id: 'fixture' }])), expected);
  assert.equal(findDesignDigest(make([])), null);
  assert.equal(findDesignDigest({ status: 404, body: Buffer.from('{}') }), null);
});

test('built client range rejects missing, invalid or mismatched metadata', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { bridgeRange } = require('./desktop-probe.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-range-'));
  try {
    const dist = path.join(root, 'renderer/dist/web'); fs.mkdirSync(dist, { recursive: true });
    const file = path.join(dist, 'build-commit.json'), bridge = { init() {} }, sha = 'a'.repeat(40);
    const metadata = { schema_version: 1, build_commit: sha, min_protocol_version: 2, max_protocol_version: 2 };
    const check = value => { fs.writeFileSync(file, JSON.stringify(value)); return bridgeRange(bridge, root, sha); };
    assert.deepEqual(check(metadata), { min: 2, max: 2 });
    assert.equal(check({ ...metadata, min_protocol_version: 3 }), null);
    assert.equal(check({ ...metadata, max_protocol_version: '2' }), null);
    assert.equal(check({ ...metadata, build_commit: 'b'.repeat(40) }), null);
    fs.unlinkSync(file); assert.equal(bridgeRange(bridge, root, sha), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('dashboard discovery does not follow a catalog outside its root', () => {
  const fs = require('node:fs'); const path = require('node:path'); const { findDashboardSample } = require('./desktop-probe.cjs');
  const parent = fs.mkdtempSync(path.join(require("node:os").tmpdir(), 'outside-'));
  try {
    const root = path.join(parent, 'root'); fs.mkdirSync(path.join(root, 'v1', 'web'), { recursive: true });
    fs.writeFileSync(path.join(parent, 'outside.json'), JSON.stringify({ expected: digest('sample') }));
    fs.symlinkSync(path.join(parent, 'outside.json'), path.join(root, 'v1', 'catalog.json'));
    fs.writeFileSync(path.join(root, 'v1', 'web', 'sample.js'), 'sample');
    assert.equal(findDashboardSample(root, c => new Map([['web/sample.js', c.expected]])), null);
  } finally { fs.rmSync(parent, { recursive: true, force: true }); }
});

test('unauthorized identity check differs from its positive control only by login', () => {
  const { identityHeaders } = require('./desktop-probe.cjs');
  const pair = identityHeaders('owner@example.com', { Self: { TailscaleIPs: ['192.0.2.1'] } });
  assert.equal(pair.allowed['tailscale-user-login'], 'owner@example.com');
  assert.notEqual(pair.denied['tailscale-user-login'], pair.allowed['tailscale-user-login']);
  assert.equal(pair.allowed['x-forwarded-for'], pair.denied['x-forwarded-for']);
  assert.equal(pair.allowed['x-forwarded-proto'], 'https');
  assert.notEqual(identityHeaders('probe@example.com', { Self: { TailscaleIPs: ['192.0.2.1'] } }).denied['tailscale-user-login'], 'probe@example.com');
  assert.throws(() => identityHeaders('owner@example.com', { Self: { TailscaleIPs: [] } }));
});

test('identity controls reject absent identity and missing proxy provenance', async () => {
  const { checkUnauthorized } = require('./desktop-probe.cjs');
  const headers = { allowed: { 'tailscale-user-login': 'allowed', 'x-forwarded-proto': 'https' }, denied: { 'tailscale-user-login': 'denied', 'x-forwarded-proto': 'https' } };
  const requests = [];
  const status = async value => { requests.push(value); return value === headers.allowed ? 200 : 401; };
  assert.equal(await checkUnauthorized(status, headers), true);
  assert.deepEqual(requests, [headers.allowed, headers.denied, {}, { 'tailscale-user-login': 'allowed' }]);
  assert.equal(await checkUnauthorized(async value => Object.keys(value).length === 0 ? 200 : status(value), headers), false);
  assert.equal(await checkUnauthorized(async value => value['tailscale-user-login'] === 'allowed' && !value['x-forwarded-proto'] ? 200 : status(value), headers), false);
});

test('post readback checks every surface of the frozen build and the actual welcome independently', () => {
  const { checkBuild, daemonIdentity } = require('./desktop-probe.cjs');
  const sha = 'a'.repeat(40);
  const expected = { build_id: '1'.repeat(16), release_sha: sha, build_commit: sha, schema_version: 2,
    protocol_version: 2, min_protocol_version: 2, max_protocol_version: 2 };
  const health = { ok: true, ...expected };
  checkBuild(health, expected, sha);
  for (const key of Object.keys(health)) assert.throws(() => checkBuild({ ...health, [key]: null }, expected, sha));
  assert.throws(() => checkBuild(health, expected, 'c'.repeat(40)));
  const legacy = { type: 'welcome', protocol_version: 2, runtime_sha: 'b'.repeat(40) };
  const observed = daemonIdentity(legacy, health);
  assert.deepEqual(observed, { runtime_sha: legacy.runtime_sha, min: 2, max: 2, version: 2 });
  for (const patch of [{ type: 'hello' }, { runtime_sha: '' }, { min_protocol_version: 2 },
    { max_protocol_version: 2 }, { protocol_version: 3, min_protocol_version: 3, max_protocol_version: 4 },
    { min_protocol_version: 3, max_protocol_version: 2 }, { min_protocol_version: 0, max_protocol_version: 2 }]) {
    assert.throws(() => daemonIdentity({ ...legacy, ...patch }, health));
  }
});

test('existing identity publication must name the same root, origin and loopback listener', () => {
  const { publicationOwned } = require('./desktop-probe.cjs');
  const config = { origin: 'https://fixture.example.test', bind: '127.0.0.1', port: 12345, https_port: 443 };
  const status = { TCP: { 443: { HTTPS: true } },
    Web: { 'fixture.example.test:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:12345' } } } } };
  assert.equal(publicationOwned(config, status), true);
  assert.equal(publicationOwned(config, { Web: {}, TCP: {} }), false);
  assert.throws(() => publicationOwned({ ...config, port: 12346 }, status));
  assert.throws(() => publicationOwned({ ...config, origin: 'https://other.example.test' }, status));
  assert.throws(() => publicationOwned(config, { ...status, Web: {} }));
});

test('legacy aliases preserve search while retired entries remain absent', async () => {
  const { checkRoutes } = require('./desktop-probe.cjs');
  const seen = [];
  const request = route => {
    seen.push(route);
    return route.includes('?') ? { status: 302, location: '/?probe=1' } : { status: 404 };
  };
  await checkRoutes(request);
  assert.equal(seen.length, 9);
  for (const fault of seen.slice()) {
    await assert.rejects(checkRoutes(route => route === fault ? { status: 302, location: '/' } : request(route)));
  }
});

test('failed command never prints its private input', () => {
  const result = require('node:child_process').spawnSync(process.execPath, [require.resolve('./desktop-probe.cjs'),
    '/missing-fixture-private/descriptor', '/missing-fixture-private', 'a'.repeat(40)], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { ok: false });
});

test('local verification stays on loopback and requires the identity refusal at every protected route', async () => {
  const { verifyRefusal } = require('./desktop-probe.cjs');
  const config = { bind: '127.0.0.1', port: 54321 };
  const seen = [];
  const denied = { status: 401, body: Buffer.from('{"error":"tailnet identity required"}') };
  await verifyRefusal(config, async (...args) => { seen.push(args); return denied; });
  assert.deepEqual(seen, ['/', '/api/health', '/next/bundle.js'].map(route => ['http://127.0.0.1:54321', route]));
  for (const wrong of [{ ...denied, status: 200 }, { ...denied, status: 302 }, { ...denied, body: Buffer.from('{}') }]) {
    await assert.rejects(verifyRefusal(config, async (_, route) => route === '/api/health' ? wrong : denied), /refusal/);
  }
});
