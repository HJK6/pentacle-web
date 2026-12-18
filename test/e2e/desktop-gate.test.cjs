'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const { validFixtureEnv, validWelcome } = require('./desktop-gate.cjs');

test('fixture placement and environment fail closed', () => {
  const parent = fs.mkdtempSync(path.join(__dirname, 'gate-env-'));
  try {
    const root = path.join(parent, 'isolated'), home = path.join(root, 'home'), tmp = path.join(root, 'tmp'), runtime = path.join(root, 'runtime');
    fs.mkdirSync(root, { mode: 0o700 }); fs.mkdirSync(home, { mode: 0o700 }); fs.mkdirSync(tmp, { mode: 0o700 }); fs.mkdirSync(runtime, { mode: 0o700 }); fs.mkdirSync(path.join(parent, 'browsers'));
    const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_TEMP: parent,
      DESKTOP_FIXTURE_ROOT: root, HOME: home, TMPDIR: tmp, TMUX_TMPDIR: tmp, PENTACLE_RUNTIME_DIR: runtime,
      XDG_CONFIG_HOME: path.join(home, '.config'), PLAYWRIGHT_BROWSERS_PATH: path.join(parent, 'browsers'), PATH: '/usr/bin' };
    assert.equal(validFixtureEnv(env), true);
    const runnerAlias = path.join(parent, 'runner-link'); fs.symlinkSync(parent, runnerAlias, 'dir');
    const aliasRoot = path.join(runnerAlias, 'isolated');
    assert.equal(validFixtureEnv({ ...env, RUNNER_TEMP: runnerAlias, DESKTOP_FIXTURE_ROOT: aliasRoot, HOME: path.join(aliasRoot, 'home'), PENTACLE_RUNTIME_DIR: path.join(aliasRoot, 'runtime'), TMPDIR: path.join(aliasRoot, 'tmp'), TMUX_TMPDIR: path.join(aliasRoot, 'tmp'), XDG_CONFIG_HOME: path.join(aliasRoot, 'home', '.config'), PLAYWRIGHT_BROWSERS_PATH: path.join(runnerAlias, 'browsers') }), true);
    assert.equal(validFixtureEnv({ ...env, GITHUB_ACTIONS: 'false' }), false);
    assert.equal(validFixtureEnv({ ...env, RUNNER_ENVIRONMENT: 'self-hosted' }), false);
    assert.equal(validFixtureEnv({ ...env, PENTACLE_DAEMON_PROGRESS_PATH: 'fixture' }), false);
    assert.equal(validFixtureEnv({ ...env, TMPDIR: parent, TMUX_TMPDIR: parent }), false);
    assert.equal(validFixtureEnv({ ...env, PENTACLE_RUNTIME_DIR: parent }), false);
    assert.equal(validFixtureEnv({ ...env, PENTACLE_RUNTIME_DIR: undefined }), false);
    const runtimeAlias = path.join(root, 'runtime-link'); fs.symlinkSync(runtime, runtimeAlias, 'dir');
    assert.equal(validFixtureEnv({ ...env, PENTACLE_RUNTIME_DIR: runtimeAlias }), false);
    fs.chmodSync(tmp, 0o755); assert.equal(validFixtureEnv(env), false); fs.chmodSync(tmp, 0o700);
    const alias = path.join(root, 'alias'); fs.symlinkSync(tmp, alias, 'dir');
    assert.equal(validFixtureEnv({ ...env, TMPDIR: alias, TMUX_TMPDIR: alias }), false);
  } finally { fs.rmSync(parent, { recursive: true, force: true }); }
});

test('valid incompatible welcome remains observable before compatibility assertion', () => {
  const pin = 'a'.repeat(40);
  assert.equal(validWelcome({ type: 'welcome', protocol_version: 2, min_protocol_version: 2, max_protocol_version: 2, runtime_sha: pin }, pin), true);
  assert.equal(validWelcome({ type: 'welcome', protocol_version: 3, min_protocol_version: 3, max_protocol_version: 3, runtime_sha: pin }, pin), true);
  assert.equal(validWelcome({ type: 'welcome', protocol_version: 2, min_protocol_version: 3, max_protocol_version: 3, runtime_sha: pin }, pin), false);
  assert.equal(validWelcome({ type: 'welcome', protocol_version: 2, min_protocol_version: 2, max_protocol_version: 2, runtime_sha: 'b'.repeat(40) }, pin), false);
});

test('welcome readiness waits for runtime identity without hiding a wrong identity', () => {
  const { welcomeReady } = require('./desktop-gate.cjs');
  assert.equal(welcomeReady({ type: 'welcome', runtime_sha: '' }), false);
  assert.equal(welcomeReady({ type: 'welcome', runtime_sha: 'a'.repeat(40) }), true);
  assert.equal(welcomeReady({ type: 'welcome', runtime_sha: 'b'.repeat(40) }), true);
  assert.equal(welcomeReady({ type: 'other', runtime_sha: 'a'.repeat(40) }), false);
});

test('desktop compatibility requires overlapping valid client and welcome ranges', () => {
  const { rangesOverlap } = require('./desktop-gate.cjs');
  const client = { min_protocol_version: 2, max_protocol_version: 2 };
  assert.equal(rangesOverlap(client, { min_protocol_version: 2, max_protocol_version: 2 }), true);
  assert.equal(rangesOverlap(client, { min_protocol_version: 3, max_protocol_version: 3 }), false);
  assert.equal(rangesOverlap({ min_protocol_version: 2, max_protocol_version: 3 }, { min_protocol_version: 3, max_protocol_version: 4 }), true);
  assert.equal(rangesOverlap({ min_protocol_version: 3, max_protocol_version: 2 }, { min_protocol_version: 2, max_protocol_version: 2 }), false);
  assert.equal(rangesOverlap(client, { min_protocol_version: 0, max_protocol_version: 2 }), false);
});

test('the hosted route check rejects a lost search or an exposed retired page', async () => {
  const { checkRoutes } = require('./desktop-gate.cjs');
  const base = 'https://fixture.invalid';
  const page = fault => ({ request: { async get(url, options) {
    assert.equal(options.maxRedirects, 0);
    const { pathname, search } = new URL(url);
    const alias = ['/next', '/next/'].includes(pathname);
    const active = ['/', '/manifest.webmanifest', '/next/report.css'].includes(pathname);
    return {
      status: () => alias ? 302 : active || fault === pathname ? 200 : 404,
      headers: () => alias ? { location: '/' + (fault === pathname ? '' : search) } : {},
    };
  } } });
  await checkRoutes(page(), base);
  for (const fault of ['/next', '/next/', '/legacy', '/fixture.html']) {
    await assert.rejects(checkRoutes(page(fault), base), /unexpected response/);
  }
});
