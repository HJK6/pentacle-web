'use strict';
// Target State 11: every Web tab shares the host's one operator connection. On
// an identity host, which knows the viewer, a document upload and a send that
// carries a document are allowed only for the operator. A loopback host does
// not know the viewer and keeps the rule image sends have today.
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { operator, general, tailnetArgs, proxy, temp, writeProfile, withProfileHost } = require('./fixtures/identity_host.cjs');

const OPERATOR_ONLY = 'Only the operator can send files.';
const documentUpload = { dataBase64: Buffer.from('made-up fixture notes\n').toString('base64'), sizeHintBytes: 22,
  purpose: 'chat_attachment', filename: 'fixture notes.txt' };
const imageUpload = { dataBase64: Buffer.from('made-up image bytes').toString('base64'), sizeHintBytes: 19 };
const documentSend = ['fixture', 'agent', 'see attached', 'request-host-1', 'optimistic-host-1',
  [{ key: 'b'.repeat(64), upload_id: 'upload-fixture-1', mime: 'text/plain', filename: 'fixture_notes.txt', size: 22 }], {}];
const imageSend = ['fixture', 'agent', 'see attached', 'request-host-2', 'optimistic-host-2',
  [{ key: 'a'.repeat(64), mime: 'image/png', width: 4, height: 4, bytes: 19 }], {}];

async function asViewer(host, headers, fn) {
  const ws = new WebSocket(`ws://127.0.0.1:${host.port}/cc`, { headers });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let id = 0;
  const pending = new Map();
  ws.on('message', raw => {
    const message = JSON.parse(raw.toString());
    if (message.id !== undefined && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  });
  const call = (method, ...args) => new Promise(resolve => {
    const requestId = ++id;
    pending.set(requestId, resolve);
    ws.send(JSON.stringify({ id: requestId, method, args }));
  });
  try { return await fn(call); } finally { ws.terminate(); }
}

const errorOf = reply => reply.ok ? reply.result?.error : reply.error?.message;

test('an identity host refuses a document upload and send from a viewer who is not the operator', async t => {
  const profile = writeProfile(temp(t), {});
  // A host admits one login; with no operator binding that verified viewer is not the operator.
  await withProfileHost(profile, tailnetArgs(general), host => asViewer(host, proxy(general), async call => {
    assert.equal(errorOf(await call('chat-stream:upload-blob', documentUpload)), OPERATOR_ONLY);
    assert.equal(errorOf(await call('chat-stream:send', ...documentSend)), OPERATOR_ONLY);
    // Images keep today's rule: they reach the (here unconnected) daemon client.
    assert.notEqual(errorOf(await call('chat-stream:upload-blob', imageUpload)), OPERATOR_ONLY);
    assert.notEqual(errorOf(await call('chat-stream:send', ...imageSend)), OPERATOR_ONLY);
  }));
});

test('an identity host lets the operator upload and send a document', async t => {
  const profile = writeProfile(temp(t), {});
  await withProfileHost(profile, tailnetArgs(operator, true), host => asViewer(host, proxy(operator), async call => {
    assert.notEqual(errorOf(await call('chat-stream:upload-blob', documentUpload)), OPERATOR_ONLY);
    assert.notEqual(errorOf(await call('chat-stream:send', ...documentSend)), OPERATOR_ONLY);
  }));
});

test('a loopback host, which does not know the viewer, keeps today’s rule for documents', async t => {
  const profile = writeProfile(temp(t), {});
  await withProfileHost(profile, [], host => asViewer(host, {}, async call => {
    assert.notEqual(errorOf(await call('chat-stream:upload-blob', documentUpload)), OPERATOR_ONLY);
    assert.notEqual(errorOf(await call('chat-stream:send', ...documentSend)), OPERATOR_ONLY);
  }));
});
