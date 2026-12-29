'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const WebSocket = require('ws');
const { sourceCommit } = require('../lib/web_source.cjs');

test('standalone --config opens local Threads after login and recovers only proven legacy drafts', { timeout: 15000 }, async t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'web-pair-'));
  const write = (name, content) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, content, { mode: 0o600 });
    return file;
  };
  let host, socket;
  t.after(async () => {
    socket?.terminate();
    if (host?.pid && host.exitCode === null && host.signalCode === null) {
      const closed = once(host, 'close');
      host.kill();
      await closed;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Use the real CLI, HTTP login, WebSocket and pairing store. Only the daemon
  // operator and the foreground console are supplied by this child fixture.
  const preload = write('fixture.cjs', `
    const daemon = require(${JSON.stringify(require.resolve('../main/chat_stream_client'))});
    let operator = Object.freeze({ identity: 'a'.repeat(64) });
    daemon.init = daemon.destroy = () => {};
    daemon.localThreadOperator = () => operator;
    daemon.requestStreamEvents = async args => {
      if (args.dropOperator) operator = null;
      return { ok: true, ...(args.includeThreadOrigins && { originEvents: ['private origin'] }) };
    };
    process.stdin.isTTY = process.stdout.isTTY = true;
  `);
  const credential = write('credential', 'fixture-daemon');
  const token_file = write('login', 'fixture-login');
  const catalogRoot = path.join(root, 'catalog'), designLibraryRoot = path.join(root, 'design');
  fs.mkdirSync(catalogRoot);
  fs.mkdirSync(designLibraryRoot);
  const profile = write('profile.js', 'module.exports = ' + JSON.stringify({
    dashboards: { catalogRoot, designLibraryRoot },
    chatStream: { url: 'ws://127.0.0.1:1', tokenPath: credential, hosts: ['local'] },
  }) + ';\n');
  const bind = '127.0.0.1';
  const listener = net.createServer().listen(0, bind);
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const origin = 'http://' + bind + ':' + port;
  const descriptor = write('host.json', JSON.stringify({
    bind, port, origin, identity: 'token', credential, token_file, profile,
  }));
  host = spawn(process.execPath, ['--require', preload, require.resolve('../server'), '--config', descriptor], {
    env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, PENTACLE_RUNTIME_DIR: root },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: host.stdout });
  async function waitFor(message) {
    for (;;) {
      const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(4000) });
      if (line === message) return;
    }
  }
  await waitFor('[desktop] service listening');
  const health = origin + '/api/health';
  assert.equal((await fetch(health)).status, 401);
  const login = await fetch(origin + '/login', {
    method: 'POST', body: new URLSearchParams({ token: 'fixture-login' }), redirect: 'manual',
  });
  assert.equal(login.status, 302);
  const headers = { cookie: login.headers.get('set-cookie').split(';')[0] };
  const identity = await (await fetch(health, { headers })).json();
  assert.equal(identity.release_sha, sourceCommit());
  assert.equal(identity.build_commit, identity.release_sha);
  assert.match(identity.build_id, /^[0-9a-f]{16}$/);

  socket = new WebSocket(origin.replace('http:', 'ws:') + '/cc?lists=changes', { origin, headers });
  await once(socket, 'open');
  let seq = 0;
  async function call(method, ...args) {
    const id = ++seq;
    socket.send(JSON.stringify({ id, method, args }));
    for (;;) {
      const [bytes] = await once(socket, 'message', { signal: AbortSignal.timeout(2000) });
      const frame = JSON.parse(bytes);
      if (frame.id !== id) continue;
      assert.equal(frame.ok, true, method);
      return frame.result;
    }
  }
  const binding = path.join(root, 'thread-local-browser.v1.json');
  const history = 'chat-stream:request-stream-events';
  const options = { includeThreadOrigins: true, atomicThreadOrigins: true };
  assert.equal((await call(history, options)).originEvents, undefined);
  const first = await call('thread-scope:get');
  assert.match(first?.namespace || '', /^[a-f0-9]{64}$/);
  assert.deepEqual((await call(history, options)).originEvents, ['private origin']);
  assert.equal(fs.existsSync(binding), false);
  const url = origin.replace('http:', 'ws:') + '/cc';
  for (const options of [{ origin }, { origin: 'http://example.test', headers }]) {
    const refused = new WebSocket(url, options);
    await once(refused, 'error');
  }
  socket.terminate();
  socket = new WebSocket(url, { origin, headers: { ...headers, 'x-forwarded-for': '127.0.0.1' } });
  await once(socket, 'open');
  assert.equal(await call('thread-scope:get'), null);
  socket.terminate();
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKey = key.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  const old = require('./helpers/legacy_thread_binding').legacyBinding(profile, origin, { identity: 'a'.repeat(64) }, publicKey);
  socket = new WebSocket(url, { origin, headers });
  await once(socket, 'open');
  const issued = await call('thread-pair:challenge');
  assert.equal(issued.enroll, false);
  const transcript = JSON.stringify(['pentacle-thread-pair-v1', origin, issued.challenge, publicKey]);
  const signature = crypto.sign('sha256', Buffer.from(transcript), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  assert.deepEqual(await call('thread-pair:prove', publicKey, signature.toString('base64url'), false), { paired: true });
  assert.deepEqual(await call('thread-scope:get'), { namespace: old.namespace });
  const closed = once(socket, 'close');
  host.stdin.write('unpair\n');
  assert.equal((await closed)[0], 4003);
  assert.equal(fs.existsSync(binding), false);
  socket = new WebSocket(url, { origin, headers });
  await once(socket, 'open');
  assert.deepEqual(await call('thread-scope:get'), first);
  const lost = once(socket, 'close');
  const received = [];
  socket.on('message', frame => received.push(String(frame)));
  socket.send(JSON.stringify({ id: ++seq, method: history, args: [{ ...options, dropOperator: true }] }));
  assert.equal((await lost)[0], 1012);
  assert.equal(received.some(frame => frame.includes('private origin')), false);
});
