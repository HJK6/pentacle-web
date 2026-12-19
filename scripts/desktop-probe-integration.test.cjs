'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bridgeRange } = require('./desktop-probe.cjs');

test('releaseIdentity reads the real built client range and checks live host health', async t => {
  const root = path.join(__dirname, '..');
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'renderer/dist/web/build-commit.json')));
  const bridge = require('../main/chat_stream_client.js');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-probe-real-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const profile = path.join(scratch, 'profile.js');
  fs.writeFileSync(profile, "module.exports = {appName:'ProbeFixture',dashboards:{}};\n");
  const { main } = require('../server/index.js');
  const host = await main(['--profile', profile, '--port', '0']);
  t.after(() => host.close());
  const response = await fetch(`http://127.0.0.1:${host.port}/api/health`);
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.release_sha, metadata.build_commit);
  assert.deepEqual(bridgeRange(bridge, root), { min: metadata.min_protocol_version, max: metadata.max_protocol_version }, 'releaseIdentity must read the built client range');
  assert.equal(health.min_protocol_version, metadata.min_protocol_version);
  assert.equal(health.max_protocol_version, metadata.max_protocol_version);
});

test('real built host health reports the desktop client range with pinned daemon schema', async t => {
  const root = path.join(__dirname, '..');
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'renderer/dist/web/build-commit.json')));
  const source = fs.readFileSync(path.join(root, 'main/chat_stream_client.js'), 'utf8');
  const literal = source.match(/const DESKTOP_PROTOCOL_RANGE = \{ min: (\d+), max: (\d+) \};/);
  assert.ok(literal);
  assert.equal(metadata.min_protocol_version, Number(literal[1]));
  assert.equal(metadata.max_protocol_version, Number(literal[2]));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-health-real-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const profile = path.join(scratch, 'profile.js');
  fs.writeFileSync(profile, "module.exports = {appName:'HealthFixture',dashboards:{}};\n");
  const { main } = require('../server/index.js');
  const host = await main(['--profile', profile, '--port', '0']);
  t.after(() => host.close());
  const response = await fetch(`http://127.0.0.1:${host.port}/api/health`);
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.release_sha, metadata.build_commit);
  assert.equal(health.min_protocol_version, metadata.min_protocol_version, 'health minimum must match built client range');
  assert.equal(health.max_protocol_version, metadata.max_protocol_version, 'health maximum must match built client range');
  assert.equal(health.schema_version, require('../config/pentacle-daemon-pin.json').schema_version);
});

test('native node-pty can spawn, read a marker and exit', async () => {
  await require('./desktop-pty.cjs').nativePty();
});
