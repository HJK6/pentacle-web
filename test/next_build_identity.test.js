'use strict';

// The host's own build SHA and the daemon's runtime SHA, as the state snapshot reports them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { WebSocketServer } = require('ws');
const clientSingleton = require('../main/chat_stream_client');
const { sourceCommit } = require('../lib/web_source.cjs');
const os = require('node:os');

const root = path.resolve(__dirname, '..');
const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const buildSha = () => new clientSingleton.constructor().snapshot().build_sha;

test('a Web checkout uses its own HEAD and an exported release uses its separate stamp', t => {
  assert.equal(buildSha(), head);
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'web-export-'));
  t.after(() => fs.rmSync(app, { recursive: true, force: true }));
  const stamp = path.join(app, 'build-sha.txt');
  const exported = 'b'.repeat(40);
  fs.writeFileSync(stamp, exported + '\n');
  assert.equal(sourceCommit(app), exported);
  fs.writeFileSync(stamp, 'not a sha');
  assert.throws(() => sourceCommit(app), /Expected a full web commit/);
  execFileSync('git', ['-C', app, 'init', '-q']);
  execFileSync('git', ['-C', app, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    'commit', '-qm', 'fixture', '--allow-empty']);
  const checkout = execFileSync('git', ['-C', app, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(stamp, exported + '\n');
  assert.equal(sourceCommit(app), checkout);
});

test('the snapshot carries the build SHA and the connected daemon\'s runtime SHA', async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(resolve => server.once('listening', resolve));
  const client = new clientSingleton.constructor();
  t.after(async () => {
    client.destroy();
    for (const socket of server.clients) socket.terminate();
    await new Promise(resolve => server.close(resolve));
  });
  const runtime = 'c'.repeat(40);
  server.on('connection', socket => {
    socket.send(JSON.stringify({ type: 'welcome', runtime_sha: ` ${runtime}\n` }));
    socket.on('message', data => {
      if (JSON.parse(data.toString()).type === 'hello') socket.send(JSON.stringify({ type: 'snapshot', sessions: [], events: [] }));
    });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture handshake timed out')), 3000);
    client.init({ features: { chatUi: true }, chatStream: { url: `ws://127.0.0.1:${server.address().port}`, token: 'test-only' } },
      frame => { if (frame.type === 'snapshot') { clearTimeout(timer); resolve(); } });
  });
  assert.deepEqual([client.snapshot().build_sha, client.snapshot().runtime_sha], [head, runtime]);
});
