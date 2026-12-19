'use strict';
// Disposable HTTPS identity proxy and isolated daemon protocol fixture.
// No upstream address, user profile or live daemon is accepted as input.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { revision } = require('../test/fixtures/design_library.cjs');
const { publishRevision } = require('../lib/design_library.cjs');

async function start() {
  const [root, target] = process.argv.slice(2);
  const host = '127.0.0.1';
  const stream = 'local:release-probe';
  const { dir } = await revision(root);
  publishRevision({ dir, library: path.join(root, 'design') });
  const daemon = new WebSocketServer({ host, port: 0 });
  daemon.on('connection', socket => {
    const send = frame => socket.send(JSON.stringify(frame));
    send({ type: 'welcome', protocol_version: 2, min_protocol_version: 2, max_protocol_version: 2, runtime_sha: 'c'.repeat(40) });
    let authenticated = false;
    socket.on('message', raw => {
      const message = JSON.parse(raw);
      if (message.type === 'hello' && message.token === 'fixture-only') {
        authenticated = true;
        send({ type: 'snapshot', sessions: [{ stream_id: stream, host: 'local', session_name: 'release-probe' }], events: [] });
      } else if (authenticated && message.type === 'request_stream_events' && message.stream_id === stream) {
        send({ type: 'request_stream_events.ok', request_id: message.request_id, stream_id: stream, complete: true,
          events: [{ stream_id: stream, daemon_seq: 1, type: 'message', text: 'synthetic transcript' }] });
      } else socket.close();
    });
  });
  await once(daemon, 'listening');
  const headers = { 'x-forwarded-proto': 'https', 'x-forwarded-for': [100, 64, 0, 1].join('.'), 'tailscale-user-login': 'fixture@example.test' };
  const proxy = https.createServer({ key: fs.readFileSync(path.join(root, 'key')), cert: fs.readFileSync(path.join(root, 'cert')) },
    (request, response) => {
      if (request.method !== 'GET') return response.writeHead(405).end();
      const fault = path.join(root, 'fail-readback');
      if (request.url === '/next/bundle.js' && fs.existsSync(fault)) {
        fs.unlinkSync(fault);
        return response.writeHead(200).end('wrong release bytes');
      }
      http.get({ host, port: target, path: request.url, headers }, upstream => {
        response.writeHead(upstream.statusCode, upstream.headers);
        upstream.pipe(response);
      }).on('error', () => response.writeHead(502).end());
    });
  proxy.on('upgrade', (request, downstream, head) => {
    if (request.url !== '/cc') return downstream.destroy();
    const upstream = net.connect(Number(target), host, () => {
      const values = { ...request.headers, ...headers };
      upstream.write('GET /cc HTTP/1.1\r\n' + Object.entries(values).map(([k, v]) => k + ': ' + v).join('\r\n') + '\r\n\r\n');
      upstream.write(head);
      downstream.pipe(upstream).pipe(downstream);
    });
    for (const [from, to] of [[upstream, downstream], [downstream, upstream]]) {
      from.on('error', () => to.destroy());
      from.on('close', () => to.destroy());
    }
  });
  proxy.listen(0, host);
  await once(proxy, 'listening');
  console.log(JSON.stringify({ proxy: proxy.address().port, daemon: daemon.address().port }));
}

start().catch(error => { console.error(error); process.exit(1); });
