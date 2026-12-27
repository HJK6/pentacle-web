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
  const sendName = 'release-send';
  const sendStream = 'local:' + sendName;
  const sendAttemptsPath = path.join(root, 'send-attempts');
  let sendAttempts = 0;
  fs.writeFileSync(sendAttemptsPath, '0\n', { mode: 0o600 });
  const sendHistory = [];
  const createEvent = (stream_id, daemon_seq, kind, text) => ({
    stream_id, daemon_seq, kind, text, provider: 'codex',
    message_id: 'rehearsal-' + daemon_seq, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, daemon_seq)).toISOString(),
  });
  const retainedHistory = [createEvent(stream, 1, 'ASSIST_TEXT', 'Synthetic retained history')];
  const sessions = [[stream, 'release-probe'], [sendStream, sendName]].map(([stream_id, session_name]) => ({
    stream_id, session_name, host: 'local', provider: 'codex', session_kind: 'ordinary', visibility: 'default',
  }));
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
        send({ type: 'snapshot', sessions, events: [] });
      } else if (authenticated && message.type === 'ping') {
        send({ type: 'pong' });
      } else if (authenticated && message.type === 'prompt.list') {
        send({ type: 'prompt.list.ok', request_id: message.request_id, questions: [] });
      } else if (authenticated && message.type === 'notification.list') {
        send({ type: 'notification.list.ok', request_id: message.request_id, notifications: [] });
      } else if (authenticated && message.type === 'request_stream_events' &&
          (message.stream_id === stream || message.stream_id === sendStream)) {
        const history = message.stream_id === stream ? retainedHistory : sendHistory;
        const before = message.before_daemon_seq ?? Infinity;
        send({ type: 'request_stream_events.ok', request_id: message.request_id, stream_id: message.stream_id,
          complete: true, events: history.filter(event => event.daemon_seq < before) });
      } else if (authenticated && message.type === 'send') {
        // Record every attempt, including duplicates and wrong targets. Only
        // the one expected browser action is allowed to append to the fixture.
        fs.writeFileSync(sendAttemptsPath, `${++sendAttempts}\n`);
        const { host: requestedHost, session_name, text, request_id, optimistic_id } = message;
        if (sendAttempts !== 1 || requestedHost !== 'local' || session_name !== sendName ||
            text !== 'Synthetic rehearsal request' || !request_id || !optimistic_id) {
          send({ type: 'send.error', request_id, error: 'unexpected fixture send' });
          return;
        }
        const receipt_id = 'rehearsal-send-receipt';
        sendHistory.push(
          { ...createEvent(sendStream, 2, 'USER', text), request_id, optimistic_id, receipt_id },
          createEvent(sendStream, 3, 'ASSIST_TEXT', 'Synthetic rehearsal reply: ' + text),
        );
        send({ type: 'send.result', request_id, receipt_id, host: 'local', session_name,
          to_stream_id: sendStream, delivery: 'landed', submission_confirmed: true });
        for (const event of sendHistory) send({ type: 'chat.event', event });
      } else if (authenticated && message.type === 'asset.list' && message.spec_id === 'fixture__catalog') {
        send({ type: 'asset.list.ok', request_id: message.request_id,
          assets: [{ content_type: 'dashboard-catalog', asset_id: 'dashboard-catalog', stream_id: stream }] });
      } else if (authenticated && message.type === 'asset.get' && message.spec_id === 'fixture__catalog'
          && message.stream_id === stream && message.asset_id === 'dashboard-catalog') {
        send({ type: 'asset.get.ok', request_id: message.request_id,
          asset: { body: fs.readFileSync(path.join(root, 'catalog/v1/catalog.json'), 'utf8') } });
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
    // The browser requests incremental session lists. The release probe uses the bare path.
    if (request.url !== '/cc' && request.url !== '/cc?lists=changes') return downstream.destroy();
    if (request.url === '/cc?lists=changes') fs.writeFileSync(path.join(root, 'browser-route'), 'changes');
    const upstream = net.connect(Number(target), host, () => {
      const values = { ...request.headers, ...headers };
      upstream.write('GET ' + request.url + ' HTTP/1.1\r\n' + Object.entries(values).map(([k, v]) => k + ': ' + v).join('\r\n') + '\r\n\r\n');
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
