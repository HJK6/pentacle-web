#!/usr/bin/env node
'use strict';
// Hosted-only gate: fixture helpers are always from the pinned checkout.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
let WebSocket, chromium;

const { headlessChromeArgs, localChromeEnv } = require('./lib/local_chrome.cjs');
const desktop = path.resolve(__dirname, '../..');
const host = '127.0.0.1';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
class GateError extends Error {}
const assert = (condition, message) => { if (!condition) throw new GateError(message); };

function validFixtureEnv(env) {
  const allowed = new Set(['PATH', 'HOME', 'TMPDIR', 'TMUX_TMPDIR', 'XDG_CONFIG_HOME',
    'PENTACLE_RUNTIME_DIR', 'PLAYWRIGHT_BROWSERS_PATH', 'GITHUB_ACTIONS', 'RUNNER_ENVIRONMENT', 'RUNNER_TEMP', 'DESKTOP_FIXTURE_ROOT']);
  if (Object.keys(env).some(key => !allowed.has(key)) || env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted' || !env.PATH) return false;
  try {
    const runner = fs.realpathSync(env.RUNNER_TEMP), root = fs.realpathSync(env.DESKTOP_FIXTURE_ROOT);
    const home = fs.realpathSync(env.HOME), tmp = fs.realpathSync(env.TMPDIR), runtime = fs.realpathSync(env.PENTACLE_RUNTIME_DIR);
    if ([env.DESKTOP_FIXTURE_ROOT, env.HOME, env.TMPDIR, env.PENTACLE_RUNTIME_DIR].some(dir => fs.lstatSync(dir).isSymbolicLink())) return false;
    if (!root.startsWith(runner + path.sep) || home !== path.join(root, 'home') || tmp !== path.join(root, 'tmp') || runtime !== path.join(root, 'runtime') ||
        env.TMUX_TMPDIR !== env.TMPDIR || path.resolve(env.XDG_CONFIG_HOME) !== path.join(path.resolve(env.HOME), '.config') ||
        !fs.realpathSync(env.PLAYWRIGHT_BROWSERS_PATH).startsWith(runner + path.sep)) return false;
    for (const dir of [root, home, tmp, runtime]) {
      const info = fs.lstatSync(dir);
      if (info.isSymbolicLink() || !info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) return false;
    }
    return true;
  } catch (_) { return false; }
}
function welcomeReady(frame) {
  return frame?.type === 'welcome' && /^[0-9a-f]{40}$/.test(frame.runtime_sha || '');
}
function validWelcome(frame, pin) {
  return frame?.type === 'welcome' && frame.runtime_sha === pin && /^[0-9a-f]{40}$/.test(pin || '') &&
    Number.isInteger(frame.protocol_version) && Number.isInteger(frame.min_protocol_version) &&
    Number.isInteger(frame.max_protocol_version) && frame.min_protocol_version > 0 &&
    frame.min_protocol_version <= frame.protocol_version && frame.protocol_version <= frame.max_protocol_version;
}

function rangesOverlap(client, welcome) {
  const valid = value => Number.isInteger(value?.min_protocol_version) && Number.isInteger(value?.max_protocol_version) &&
    value.min_protocol_version > 0 && value.min_protocol_version <= value.max_protocol_version;
  return valid(client) && valid(welcome) && client.min_protocol_version <= welcome.max_protocol_version &&
    welcome.min_protocol_version <= client.max_protocol_version;
}

function port() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, host, () => { const value = server.address().port; server.close(error => error ? reject(error) : resolve(value)); });
  });
}
function welcome(portNumber) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${host}:${portNumber}`);
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('daemon welcome timeout')); }, 2000);
    socket.once('message', raw => {
      clearTimeout(timer);
      try { const frame = JSON.parse(raw.toString()); socket.close(); resolve(frame); }
      catch (_) { socket.terminate(); reject(new Error('invalid welcome')); }
    });
    socket.once('error', () => { clearTimeout(timer); reject(new Error('daemon not ready')); });
  });
}
async function waitWelcome(portNumber, proc) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    if (proc.exitCode !== null) throw new GateError('fixture daemon exited');
    try { const frame = await welcome(portNumber); if (welcomeReady(frame)) return frame; } catch (_) { /* Wait for owned daemon readiness. */ }
    await delay(250);
  }
  throw new GateError('fixture daemon did not become ready');
}
function groupExists(pid) {
  try { process.kill(-pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw new GateError('fixture cleanup failed'); }
}
async function stop(proc) {
  if (!proc || !proc.pid || !groupExists(proc.pid)) return;
  if (proc.exitCode !== null || proc.signalCode !== null) throw new GateError('fixture cleanup failed');
  try { process.kill(-proc.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  const deadline = Date.now() + 5000;
  while (groupExists(proc.pid) && Date.now() < deadline) await delay(100);
  if (groupExists(proc.pid)) {
    // Once the leader exits, a reused group ID cannot be safely signalled.
    if (proc.exitCode !== null || proc.signalCode !== null) throw new GateError('fixture cleanup failed');
    try { process.kill(-proc.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    const killDeadline = Date.now() + 3000;
    while (groupExists(proc.pid) && Date.now() < killDeadline) await delay(100);
    if (groupExists(proc.pid)) throw new GateError('fixture cleanup failed');
  }
}

async function checkRoutes(page, base) {
  const check = async (route, status, location) => {
    const reply = await page.request.get(base + route, { maxRedirects: 0 });
    assert(reply.status() === status && reply.headers().location === location, 'unexpected response for ' + route);
  };
  await check('/', 200);
  for (const alias of ['/next', '/next/']) await check(alias + '?probe=1', 302, '/?probe=1');
  for (const retired of ['/legacy', '/legacy/', '/web.html', '/fixture.html', '/bundle.js', '/asset-popout.html']) {
    await check(retired, 404);
  }
  await check('/manifest.webmanifest', 200);
  await check('/next/report.css', 200);
}

async function main() {
  assert(validFixtureEnv(process.env), 'fixture isolation assertion failed');
  ({ WebSocket } = require('ws')); ({ chromium } = require('playwright'));
  const daemon = fs.realpathSync(process.argv[2]);
  const pins = require(path.join(desktop, 'config/pentacle-daemon-pin.json'));
  assert(process.argv.length === 3 || (process.argv.length === 4 && process.argv[3] === '--previous'), 'unexpected gate argument');
  const pin = { ...pins, commit: process.argv[3] === '--previous' ? pins.previous_commit : pins.commit };
  const sha = execFileSync('git', ['-C', daemon, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert(pin.repository === 'HJK6/pentacle' && /^[0-9a-f]{40}$/.test(pin.commit) && sha === pin.commit, 'daemon pin assertion failed');
  assert(!execFileSync('git', ['-C', daemon, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim(), 'dirty daemon checkout');
  console.log(`daemon pin ${pin.commit}; checkout ${sha}`);
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR), 'desktop-gate-'));
  fs.chmodSync(scratch, 0o700);
  const daemonScript = path.join(daemon, 'test/e2e/lib/web_gate_daemon.py');
  const seeder = path.join(daemon, 'test/e2e/lib/seed_web_gate.py');
  const python = 'python3';
  const db = path.join(scratch, 'sessions.db');
  const fixtureToken = path.join(scratch, 'fixture.token');
  fs.writeFileSync(fixtureToken, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const loginToken = crypto.randomBytes(32).toString('hex');
  const loginFile = path.join(scratch, 'login.token');
  fs.writeFileSync(loginFile, loginToken, { mode: 0o600 });
  let daemonProc, hostProc, browser, primaryError, cleanupFailed = false;
  const log = fs.openSync(path.join(scratch, 'fixture.log'), 'a', 0o600);
  try {
    execFileSync(python, [daemonScript, scratch, '--issue'], { cwd: daemon, stdio: 'ignore' });
    execFileSync(python, [seeder, '--db', db, '--host', 'local', '--session', 'desktop-fixture',
      '--token-file', fixtureToken, '--blob-root', path.join(scratch, 'blobs')], { cwd: daemon, stdio: 'ignore' });
    const daemonPort = await port();
    daemonProc = spawn(python, [daemonScript, scratch, '--host', host, '--port', String(daemonPort),
      '--local-host', 'local', '--db', db, '--notifications-db', path.join(scratch, 'notifications.db'),
      '--assets-db', path.join(scratch, 'assets.db'), '--blob-root', path.join(scratch, 'blobs'),
      '--disable-hosts', '--disable-mirror', '--disable-nudges', '--disable-outbound-notices',
      '--disable-remote-presence', '--disable-reconciler'], { cwd: daemon, stdio: ['ignore', log, log], detached: true });
    daemonProc.on('error', () => {});
    const frame = await waitWelcome(daemonPort, daemonProc);
    assert(validWelcome(frame, pin.commit), 'welcome identity assertion failed');
    console.log(`welcome range ${frame.min_protocol_version}-${frame.max_protocol_version}; protocol ${frame.protocol_version}; runtime ${frame.runtime_sha}`);
    const desktopPort = await port();
    const profile = path.join(scratch, 'profile.js');
    const catalogRoot = path.join(scratch, 'catalog'), designLibraryRoot = path.join(scratch, 'design');
    fs.mkdirSync(catalogRoot, { mode: 0o700 }); fs.mkdirSync(designLibraryRoot, { mode: 0o700 });
    const credential = path.join(scratch, 'operator-auth/token');
    fs.writeFileSync(profile, `module.exports = ${JSON.stringify({ appName: 'Pentacle', features: { chatUi: true },
      hosts: { local: { kind: 'local' } }, agents: {}, dashboards: { catalogRoot, designLibraryRoot },
      chatStream: { url: `ws://${host}:${daemonPort}`, localHost: 'local', hosts: ['local'], tokenPath: credential } })};\n`, { mode: 0o600 });
    const privateConfig = path.join(scratch, 'desktop.json');
    fs.writeFileSync(privateConfig, JSON.stringify({ bind: host, port: desktopPort, identity: 'token',
      origin: `http://${host}:${desktopPort}`, profile,
      credential, token_file: loginFile }), { mode: 0o600 });
    hostProc = spawn(process.execPath, [path.join(desktop, 'server/index.js')],
      { cwd: desktop, env: { ...process.env, PENTACLE_DESKTOP_CONFIG: privateConfig }, stdio: ['ignore', log, log], detached: true });
    hostProc.on('error', () => {});
    browser = await chromium.launch({ headless: true, env: localChromeEnv(scratch), args: headlessChromeArgs([], { playwright: true }) });
    const page = await browser.newPage();
    // Hold a reference so the test can interrupt a real authenticated socket.
    await page.addInitScript(require('./lib/next_linked_chat').installLinkedChatFixture);
    await page.addInitScript(() => {
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args);
          if (new URL(this.url).pathname === '/cc') window.fixtureBridge = this;
        }
      };
    });
    const base = `http://${host}:${desktopPort}`;
    const end = Date.now() + 30000;
    for (;;) {
      if (hostProc.exitCode !== null) throw new GateError('desktop host exited');
      try { await page.goto(base + '/login'); break; }
      catch (_) { if (Date.now() >= end) throw new GateError('desktop host did not become ready'); await delay(250); }
    }
    const denied = await page.request.get(base + '/api/health');
    assert(denied.status() === 401, 'unauthenticated health was available');
    await page.locator('input[name=token]').fill(loginToken);
    await Promise.all([page.waitForURL(base + '/'), page.locator('button[type=submit]').click()]);
    await page.waitForFunction(() => !!window.cc && !!window.PentacleChatStore);
    try {
      await page.waitForFunction(async () => {
        const state = await window.cc.getChatStreamState();
        return state.connected === true && (state.sessions || []).some(row => row.stream_id === 'local:desktop-fixture');
      }, null, { timeout: 15000 });
    } catch (_) { throw new GateError('desktop compatibility assertion failed'); }
    await checkRoutes(page, base);
    const snapshot = await page.evaluate(() => window.cc.getChatStreamState());
    const clientRange = JSON.parse(fs.readFileSync(path.join(desktop, 'renderer/dist/web/build-commit.json'), 'utf8'));
    const shaWeb = execFileSync('git', ['-C', desktop, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const health = await (await page.request.get(base + '/api/health')).json();
    assert(clientRange.build_commit === shaWeb && health.release_sha === shaWeb && health.build_commit === shaWeb &&
      health.build_id && health.min_protocol_version === clientRange.min_protocol_version &&
      health.max_protocol_version === clientRange.max_protocol_version, 'served web identity mismatch');
    assert(rangesOverlap(clientRange, frame), 'desktop compatibility assertion failed');
    assert(snapshot.runtime_sha === pin.commit, 'desktop runtime identity assertion failed');
    await page.waitForFunction(() => window.PentacleChatStore.getState().sessions.some(row => row.stream_id === 'local:desktop-fixture'));
    await page.evaluate(() => window.__fixtureOpenLinkedChat('local:desktop-fixture', true));
    const transcript = page.locator('.thread').filter({ hasText: 'fixture assistant reply for the web gate' });
    await transcript.first().waitFor();
    await page.evaluate(() => {
      window.disconnectedBridge = window.fixtureBridge;
      window.disconnectedBridge.close();
    });
    await page.waitForFunction(async expected => {
      if (window.fixtureBridge === window.disconnectedBridge || window.fixtureBridge.readyState !== 1) return false;
      const current = await window.cc.getChatStreamState();
      return current.connected && current.runtime_sha === expected &&
        current.sessions.some(row => row.stream_id === 'local:desktop-fixture');
    }, pin.commit, { timeout: 15000 });
    await transcript.first().waitFor();
    assert((await transcript.first().textContent()).split('fixture assistant reply for the web gate').length === 2,
      'seeded reply missing or duplicated after reconnect');
    console.log('desktop compatibility assertion passed with seeded transcript', shaWeb, health.build_id);
  } catch (error) {
    primaryError = error;
  } finally {
    if (browser) await browser.close().catch(() => { cleanupFailed = true; });
    try { await stop(hostProc); } catch (_) { cleanupFailed = true; }
    try { await stop(daemonProc); } catch (_) { cleanupFailed = true; }
    const tmuxSocket = path.join(process.env.TMUX_TMPDIR, `tmux-${process.getuid()}`, 'default');
    if (fs.existsSync(tmuxSocket)) {
      try { execFileSync('tmux', ['kill-server'], { stdio: 'ignore' }); } catch (_) { cleanupFailed = true; }
      if (fs.existsSync(tmuxSocket)) cleanupFailed = true;
    }
    try { fs.closeSync(log); } catch (_) { cleanupFailed = true; }
    if (!cleanupFailed) {
      try { fs.rmSync(scratch, { recursive: true, force: true }); } catch (_) { cleanupFailed = true; }
    }
  }
  if (primaryError) {
    if (cleanupFailed) console.error('fixture cleanup failed');
    throw primaryError;
  }
  if (cleanupFailed) throw new GateError('fixture cleanup failed');
}
if (require.main === module) {
  main().catch(error => { console.error(error instanceof GateError ? error.message : 'desktop gate failed'); process.exitCode = 1; });
}
module.exports = { validFixtureEnv, validWelcome, welcomeReady, rangesOverlap, checkRoutes };
