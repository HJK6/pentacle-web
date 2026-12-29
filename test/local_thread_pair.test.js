'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { legacyBinding } = require('./helpers/legacy_thread_binding');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const WebSocket = require('ws');
const { main, createAuth } = require('../server');
const daemon = require('../main/chat_stream_client');

function signingKey() {
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKey = key.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  return {
    publicKey,
    sign(origin, nonce) {
      const transcript = JSON.stringify(['pentacle-thread-pair-v1', origin, nonce, publicKey]);
      return crypto.sign('sha256', Buffer.from(transcript), {
        key: key.privateKey, dsaEncoding: 'ieee-p1363',
      }).toString('base64url');
    },
  };
}

// Use the real Web host and bridge, with only the authenticated daemon and
// foreground console supplied by the fixture. Never use the caller's profile.
async function start(t, login) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'local-pair-'));
  const profile = path.join(dir, 'profile.js'), tokenPath = path.join(dir, 'fixture');
  const before = process.env.PENTACLE_CONFIG;
  const original = daemon.localThreadOperator;
  const operator = Object.freeze({ identity: 'a'.repeat(64) });
  const stdin = Object.assign(new PassThrough(), { isTTY: true });
  const stdout = Object.assign(new PassThrough(), { isTTY: true });
  const args = ['--profile', profile, '--port', '0'];
  let host;
  t.after(async () => {
    try { await host?.close(); } finally {
      stdin.destroy(); stdout.destroy();
      if (before === undefined) delete process.env.PENTACLE_CONFIG;
      else process.env.PENTACLE_CONFIG = before;
      if (original === undefined) delete daemon.localThreadOperator;
      else daemon.localThreadOperator = original;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(tokenPath, 'fixture', { mode: 0o600 });
  const chatStream = { url: 'ws://127.0.0.1:7791', tokenPath, hosts: ['local'] };
  fs.writeFileSync(profile, 'module.exports = ' + JSON.stringify({ chatStream, agents: {} }), { mode: 0o600 });
  process.env.PENTACLE_CONFIG = profile;
  t.mock.method(daemon, 'init', () => {});
  t.mock.method(daemon, 'destroy', () => {});
  daemon.localThreadOperator = () => operator;
  const headers = {};
  if (login) {
    const file = path.join(dir, 'login');
    fs.writeFileSync(file, 'fictional-login', { mode: 0o600 });
    args.push('--token-file', file);
    headers.cookie = createAuth('fictional-login').setCookieHeader().split(';')[0];
  }
  host = await main(args, { buildId: 'fixture' }, { stdin, stdout, env: {} });
  async function browser() {
    const socket = new WebSocket('ws://127.0.0.1:' + host.port + '/cc?lists=changes', {
      origin: host.url, headers,
    });
    await once(socket, 'open');
    let seq = 0;
    async function call(method, ...args) {
      const id = ++seq;
      socket.send(JSON.stringify({ id, method, args }));
      for (;;) {
        const [message] = await once(socket, 'message');
        const frame = JSON.parse(message);
        if (frame.id === id) return frame;
      }
    }
    return { call, socket };
  }
  return { browser };
}

for (const login of [false, true]) {
  test('embedded host cannot grant local Threads, token = ' + login, async t => {
    const { browser } = await start(t, login);
    const first = await browser();
    assert.equal((await first.call('thread-scope:get')).result, null);
    assert.equal((await first.call('thread-pair:challenge')).result, null);
  });
}

const { createLocalThreadPairing } = require('../server/local_thread_pair');
const { runScopedThreadOperation } = require('../server/thread_scope');
const authority = '127.0.0.1:7795';
const origin = 'http://' + authority;

function privateProfile(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'browser-profile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.chmodSync(dir, 0o700);
  const profilePath = path.join(dir, 'profile.js');
  fs.writeFileSync(profilePath, 'module.exports = {};', { mode: 0o600 });
  return profilePath;
}

function setup(t, { profilePath = privateProfile(t), tty = true, env = {} } = {}) {
  const stdin = Object.assign(new PassThrough(), { isTTY: tty });
  const stdout = Object.assign(new PassThrough(), { isTTY: tty });
  const model = { actor: { identity: 'c'.repeat(64) }, time: 0, log: '' };
  stdout.on('data', chunk => { model.log += chunk; });
  const pairing = createLocalThreadPairing({ profilePath, appRoot: path.resolve(__dirname, '..'),
    terminal: { stdin, stdout, env }, now: () => model.time,
    operator: () => model.actor, authorized: sender => !sender.closed });
  t.after(() => { pairing?.close(); stdin.destroy(); stdout.destroy(); });
  function connect(headers = {}, socket = {}, url = '/cc') {
    const sender = {}, event = { sender };
    const headersDistinct = { host: [authority], origin: [origin], ...headers };
    pairing.attach(sender, { url, headersDistinct, headers: { origin: headersDistinct.origin[0] },
      socket: { localPort: 7795, localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', ...socket } },
    ended => { sender.closed = true; sender.ended = ended; });
    return { event, scope: () => pairing.get(event), challenge: () => pairing.challenge(event),
      prove: (key, issued) => pairing.prove(event, key.publicKey, key.sign(origin, issued.challenge), issued.enroll) };
  }
  async function command(line) {
    stdin.write(line + '\n');
    await new Promise(resolve => setImmediate(resolve));
  }
  const legacy = key => legacyBinding(profilePath, origin, model.actor, key.publicKey);
  return { model, pairing, connect, command, profilePath, legacy };
}

test('only the exact loopback upgrade can read Threads or recover old drafts', t => {
  const { connect } = setup(t);
  for (const headers of [{ host: ['example.invalid:7795'] }, { host: [authority, authority] },
    { origin: [] }, { origin: [origin, origin] }, { origin: ['http://localhost:7795'] },
    { forwarded: ['for=127.0.0.1'] }, { 'x-forwarded-host': [authority] }, { 'x-real-ip': ['127.0.0.1'] },
    { 'tailscale-user-login': ['fixture'] }, { via: ['proxy'] }]) {
    assert.equal(connect(headers).challenge(), null);
    assert.equal(connect(headers).scope(), null);
  }
  assert.equal(connect({}, { localPort: 7796 }).challenge(), null);
  assert.equal(connect({}, { remoteAddress: '192.0.2.2' }).challenge(), null);
  assert.equal(connect({}, {}, '/cc/other').challenge(), null);
  assert.equal(connect().challenge().enroll, false);
  assert.match(connect().scope().namespace, /^[a-f0-9]{64}$/);
});

test('one login grants Threads without enrollment or disclosure of an existing binding', async t => {
  const f = setup(t), first = f.connect(), key = signingKey();
  const base = first.scope();
  assert.match(base?.namespace || '', /^[a-f0-9]{64}$/);
  const before = f.connect().challenge();
  assert.deepEqual(before, { challenge: before.challenge, enroll: false });
  const old = f.legacy(key);
  const second = f.connect(), challenge = second.challenge();
  assert.deepEqual(challenge, { challenge: challenge.challenge, enroll: false });
  assert.equal(second.prove(signingKey(), challenge), null);
  assert.deepEqual(second.scope(), base);
  assert.notEqual(base.namespace, old.namespace);
  assert.equal(second.prove(key, second.challenge()), null, 'cannot switch storage after first use');
  const original = f.connect(), issued = original.challenge();
  assert.ok(original.prove(key, issued));
  assert.equal(original.prove(key, issued), null);
  assert.deepEqual(original.scope(), { namespace: old.namespace });
  assert.equal(f.pairing.isCurrent(second.event.sender, old.namespace), false);
  await f.command('unpair');
  assert.equal(original.event.sender.ended, true);
  assert.deepEqual(second.scope(), base);
  assert.deepEqual(f.connect().scope(), base);
  assert.match(f.model.log, /draft.*access/i);
});

test('old proof expires and a remote terminal cannot remove the binding', async t => {
  const f = setup(t, { env: { TMUX: 'session' } }), key = signingKey();
  const old = f.legacy(key), tab = f.connect(), challenge = tab.challenge();
  f.model.time += 120001;
  assert.equal(tab.prove(key, challenge), null);
  await f.command('unpair');
  assert.ok(tab.prove(key, tab.challenge()));
  assert.equal(tab.scope().namespace, old.namespace);
});

test('a lost operator blocks a held default read and retires the socket without erasing drafts', async t => {
  const f = setup(t), page = f.connect(), { sender } = page.event;
  const { namespace } = page.scope();
  let finish;
  const pending = runScopedThreadOperation({ authority: f.pairing, sender, namespace,
    operation: () => new Promise(resolve => { finish = resolve; }) });
  f.model.actor = null;
  finish('held');
  await assert.rejects(pending, /scope unavailable/);
  assert.equal(sender.closed, true);
  assert.equal(sender.ended, false);
  assert.equal(f.connect().scope(), null);
});

test('a background restart requires the same installation, credential and fresh socket proof', async t => {
  const f = setup(t), key = signingKey(), a = f.connect();
  f.legacy(key);
  assert.ok(a.prove(key, a.challenge()));
  const old = a.scope();
  const file = path.join(path.dirname(f.profilePath), 'thread-local-browser.v1.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  f.pairing.close();
  const restart = setup(t, { profilePath: f.profilePath, tty: false });
  const tab = restart.connect();
  assert.notDeepEqual(restart.connect().scope(), old);
  assert.ok(tab.prove(key, tab.challenge()));
  assert.deepEqual(tab.scope(), old);
  const copy = setup(t);
  fs.copyFileSync(file, path.join(path.dirname(copy.profilePath), path.basename(file)));
  assert.equal(copy.connect().challenge(), null);
  restart.model.actor = { identity: 'd'.repeat(64) };
  assert.equal(tab.scope(), null);
  assert.equal(tab.event.sender.closed, true);
  assert.equal(restart.connect().challenge(), null);
});

test('a revoked binding blocks late replies and retires idle sockets', async t => {
  const f = setup(t), key = signingKey(), a = f.connect();
  f.legacy(key);
  assert.ok(a.prove(key, a.challenge()));
  const { namespace } = a.scope();
  const { sender } = a.event;
  let release;
  const reply = runScopedThreadOperation({ authority: f.pairing, sender, namespace,
    operation: () => new Promise(resolve => { release = resolve; }) });
  await f.command('unpair');
  release('private response');
  await assert.rejects(reply, /scope unavailable/);
  assert.equal(f.pairing.isCurrent(sender, namespace), false);
  assert.equal(sender.closed, true);
  assert.equal(sender.ended, true);
});

test('a daemon that goes away or comes back ends the connection but not the pairing', async t => {
  const f = setup(t), key = signingKey();
  f.legacy(key);
  const paired = () => { const page = f.connect(); assert.ok(page.prove(key, page.challenge())); return page; };
  const { actor } = f.model;
  for (const [change, undo] of [
    [() => { f.model.actor = null; }, () => { f.model.actor = actor; }],
    [() => { f.model.actor = { ...actor }; }, () => {}],
    [() => { f.model.actor = { identity: 'd'.repeat(64) }; }, () => { f.model.actor = actor; }],
    [() => fs.chmodSync(path.join(path.dirname(f.profilePath), 'thread-local-browser.v1.json'), 0o644),
      () => fs.chmodSync(path.join(path.dirname(f.profilePath), 'thread-local-browser.v1.json'), 0o600)],
  ]) {
    const { sender } = paired().event;
    change(); f.pairing.revalidate(); undo();
    assert.equal(sender.closed, true);
    assert.equal(sender.ended, false);
  }
  const { sender } = paired().event;
  fs.unlinkSync(path.join(path.dirname(f.profilePath), 'thread-local-browser.v1.json'));
  f.pairing.revalidate();
  assert.equal(sender.ended, true);
});

test('changed daemon socket, unsafe files and aliases fail closed', async t => {
  const f = setup(t), key = signingKey(), a = f.connect();
  f.legacy(key);
  assert.ok(a.prove(key, a.challenge()));
  const pending = f.connect(), challenge = pending.challenge();
  f.model.actor = { ...f.model.actor };
  f.pairing.revalidate();
  assert.equal(a.event.sender.closed, true);
  assert.equal(pending.prove(key, challenge), null);
  const dir = path.dirname(f.profilePath), file = path.join(dir, 'thread-local-browser.v1.json');
  fs.chmodSync(file, 0o644);
  assert.equal(pending.challenge(), null);
  assert.equal(f.connect().scope(), null);
  fs.chmodSync(file, 0o600);
  fs.linkSync(file, file + '.link');
  assert.equal(pending.challenge(), null);
  assert.equal(f.connect().scope(), null);
  fs.unlinkSync(file);
  fs.symlinkSync(file + '.link', file);
  assert.equal(pending.challenge(), null);
  assert.equal(f.connect().scope(), null);
  await f.command('unpair');
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  fs.chmodSync(dir, 0o755);
  assert.equal(setup(t, { profilePath: f.profilePath }).pairing, null);
});

test('foreign, malformed and cross-origin signatures consume their challenges without enrolling', t => {
  const f = setup(t), tab = f.connect(), key = signingKey(), other = signingKey();
  const old = f.legacy(key);
  const challenge = tab.challenge();
  assert.equal(f.pairing.prove(tab.event, key.publicKey, other.sign(origin, challenge.challenge), false), null);
  assert.equal(tab.prove(key, challenge), null);
  const next = tab.challenge();
  assert.equal(f.pairing.prove(tab.event, key.publicKey, key.sign('http://127.0.0.1:7796', next.challenge), false), null);
  tab.challenge();
  assert.equal(f.pairing.prove(tab.event, null, 'bad signature', false), null);
  assert.notEqual(tab.scope().namespace, old.namespace);
});

test('a malformed binding cannot be replaced through enrollment', t => {
  const f = setup(t);
  const file = path.join(path.dirname(f.profilePath), 'thread-local-browser.v1.json');
  fs.writeFileSync(file, '{"version":1,"version":1}', { mode: 0o600 });
  assert.equal(f.connect().challenge(), null);
  assert.equal(f.connect().scope(), null);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"version":1,"version":1}');
});

test('an unreadable or foreign binding never grants default storage', t => {
  const f = setup(t);
  f.legacy(signingKey());
  const file = path.join(path.dirname(f.profilePath), 'thread-local-browser.v1.json');
  const lstat = fs.lstatSync;
  const wrongOwner = t.mock.method(fs, 'lstatSync', (name, ...args) => {
    const stat = lstat(name, ...args);
    if (name === file) stat.uid++;
    return stat;
  });
  assert.equal(f.connect().scope(), null);
  wrongOwner.mock.restore();
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (name, ...args) => {
    if (name === file) throw Object.assign(new Error(), { code: 'EACCES' });
    return open(name, ...args);
  });
  assert.equal(f.connect().scope(), null);
});
