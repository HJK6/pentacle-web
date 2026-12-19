#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

function nativePty() {
  const pty = require('node-pty');
  if (process.platform === 'darwin') {
    const modulePath = Object.keys(require.cache).find(p => p.endsWith('/pty.node'));
    fs.accessSync(path.join(path.dirname(modulePath), 'spawn-helper'), fs.constants.X_OK);
  }
  return new Promise((resolve, reject) => {
    const marker = randomBytes(16).toString('hex');
    const child = pty.spawn('/bin/sh', ['-c', 'printf "%s" "$1"', 'probe', marker], { env: { PATH: '/usr/bin:/bin' } });
    const timer = setTimeout(() => { child.kill(); reject(new Error('native PTY timeout')); }, 5000);
    let output = '';
    child.onData(data => { output += data; });
    child.onExit(({ exitCode }) => {
      clearTimeout(timer);
      if (exitCode === 0 && output === marker) resolve();
      else reject(new Error('native PTY failed'));
    });
  });
}

// Attach only to a freshly created disposable shell. A split marker and stty
// distinguish real command output at the requested size from terminal echo.
function webPty(origin, session) {
  if (!/^release-[a-f0-9]{32}$/.test(session) || !/^https:\/\/127\.0\.0\.1:[0-9]+$/.test(origin)) {
    throw new Error('disposable local terminal required');
  }
  const { WebSocket } = require('ws');
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(new URL('/cc', origin.replace(/^https:/, 'wss:')), { origin });
    const marker = randomBytes(8).toString('hex');
    let buffer = '', sent = false, written = false, read = false;
    function finish(ok) {
      clearTimeout(timer);
      ws.terminate();
      if (ok) resolve();
      else {
        console.error('web PTY failed', { sent, written, read });
        reject(new Error('web PTY failed'));
      }
    }
    const timer = setTimeout(() => finish(false), 12000);
    const send = (method, ...args) => ws.send(JSON.stringify({ id: 1, method, args: [1, ...args] }));
    ws.on('open', () => send('pty:create', session, 'local', 80, 24));
    ws.on('error', () => finish(false));
    ws.on('message', bytes => {
      const frame = JSON.parse(bytes);
      if (frame.id === 1) {
        if (!frame.ok || !/^%[0-9]+$/.test(frame.result)) return finish(false);
        send('pty:resize', 101, 31);
        sent = true;
      }
      if (frame.event === 'pty:data' && frame.args[0] === 1) {
        buffer += frame.args[1];
        if (sent && !read && buffer.includes(marker + ' 31 101')) {
          read = true;
          send('pty:write', 'exit\r');
        }
      }
      if (frame.event === 'pty:exit') finish(read && frame.args[0] === 1 && frame.args[1] === 0);
      if (sent && !written && buffer) {
        written = true;
        send('pty:write', "sleep .3; printf '%s%s ' " + marker.slice(0, 8) + ' ' + marker.slice(8) + '; stty size\r');
      }
    });
  });
}

module.exports = { nativePty, webPty };
if (require.main === module) {
  const args = process.argv.slice(2);
  const proof = args.length ? webPty(...args) : nativePty();
  proof.then(() => console.log('PTY marker and exit verified'), () => { process.exitCode = 1; });
}
