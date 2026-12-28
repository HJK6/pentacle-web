'use strict';

// Operator document sends through the bridge: the managed upload carries its
// purpose and name, a document never goes up as a plain upload, refusals read
// as sentences, and a host that knows the viewer lets only the operator send one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { createCcHandlers, createCollector } = require('../main/cc_handlers');
const { REFUSALS } = require('../main/operator_documents');

function loadClientWithFakeWebSocket(FakeWebSocket) {
  const clientPath = require.resolve('../main/chat_stream_client');
  const wsPath = require.resolve('ws');
  const originalClientCache = require.cache[clientPath];
  const originalWsCache = require.cache[wsPath];
  delete require.cache[clientPath];
  require.cache[wsPath] = { id: wsPath, filename: wsPath, loaded: true, exports: FakeWebSocket };
  const loaded = require('../main/chat_stream_client');
  delete require.cache[clientPath];
  if (originalClientCache) require.cache[clientPath] = originalClientCache;
  if (originalWsCache) require.cache[wsPath] = originalWsCache;
  else delete require.cache[wsPath];
  return loaded;
}

function openClient() {
  class FakeWebSocket extends EventEmitter {
    constructor(url) { super(); this.url = url; this.readyState = WebSocket.OPEN; this.sent = []; FakeWebSocket.instances.push(this); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    ping() {}
    terminate() {}
  }
  FakeWebSocket.instances = [];
  Object.assign(FakeWebSocket, { CONNECTING: WebSocket.CONNECTING, OPEN: WebSocket.OPEN, CLOSING: WebSocket.CLOSING, CLOSED: WebSocket.CLOSED });
  const client = loadClientWithFakeWebSocket(FakeWebSocket);
  client._readToken = () => '';
  client.init({ chatStream: { heartbeatMs: 30000 } }, () => {});
  const ws = FakeWebSocket.instances[0];
  ws.emit('open');
  sendFrame(ws, { type: 'welcome' });
  sendFrame(ws, { type: 'snapshot', events: [], sessions: [] });
  return { client, ws };
}

function sendFrame(ws, frame) {
  ws.emit('message', Buffer.from(JSON.stringify(frame)));
}

function handlers({ uploadBlob, sendMessage, authorizeOperatorDocuments } = {}) {
  const calls = [];
  const collector = createCollector();
  createCcHandlers({ CONFIG: { chatStream: {} }, harness: true, authorizeOperatorDocuments, chatStreamClient: {
    async uploadBlob(payload) { calls.push({ type: 'uploadBlob', payload }); return uploadBlob ? uploadBlob(payload) : { blob_sha: 'b'.repeat(64) }; },
    async sendMessage(payload) { calls.push({ type: 'sendMessage', payload }); return sendMessage ? sendMessage(payload) : { delivery: 'landed' }; },
  } }).register(collector);
  const upload = (payload, sender = {}) => collector.table['chat-stream:upload-blob'].handler({ sender }, payload);
  const send = (attachments, sender = {}) => collector.table['chat-stream:send'].handler({ sender },
    'fixture', 'agent', 'see attached', 'request-1', 'optimistic-1', attachments, {});
  return { calls, upload, send };
}

const bytes = Buffer.from('made-up fixture plan\n');
const documentPayload = (overrides = {}) => ({ dataBase64: bytes.toString('base64'), sizeHintBytes: bytes.length,
  purpose: 'chat_attachment', filename: 'Fixture plan.pdf', ...overrides });
const documentDescriptor = { key: 'b'.repeat(64), upload_id: 'upload-fixture-1', mime: 'application/pdf', filename: 'Fixture_plan.pdf', size: 21 };
const imageDescriptor = { key: 'a'.repeat(64), mime: 'image/png', width: 4, height: 4, bytes: 10, sha256: 'a'.repeat(64) };

test('a document upload names its purpose and file on the init frame; an image upload is unchanged', async t => {
  const { client, ws } = openClient();
  t.after(() => client.destroy());
  const sha = createHash('sha256').update(bytes).digest('hex');
  const receipt = { blob_sha: sha, size_bytes: bytes.length, upload_id: 'upload-fixture-1', bytes: bytes.length,
    media_type: 'application/pdf', filename: 'Fixture_plan.pdf' };
  const pending = client.uploadBlob({ data: bytes, requestId: 'document-upload', purpose: 'chat_attachment', filename: 'Fixture plan.pdf' });
  const init = ws.sent.find(frame => frame.type === 'upload_blob_init' && frame.request_id === 'document-upload');
  assert.deepEqual(init, { type: 'upload_blob_init', size_hint_bytes: bytes.length, purpose: 'chat_attachment',
    filename: 'Fixture plan.pdf', request_id: 'document-upload' });
  sendFrame(ws, { type: 'upload_blob.init.ok', request_id: 'document-upload' });
  await new Promise(resolve => setImmediate(resolve));
  sendFrame(ws, { type: 'upload_blob.ok', request_id: 'document-upload', ...receipt });
  const result = await pending;
  for (const field of ['blob_sha', 'size_bytes', 'upload_id', 'bytes', 'media_type', 'filename']) assert.equal(result[field], receipt[field]);

  const image = client.uploadBlob({ data: bytes, requestId: 'image-upload' });
  image.catch(() => {});
  const imageInit = ws.sent.find(frame => frame.type === 'upload_blob_init' && frame.request_id === 'image-upload');
  assert.deepEqual(imageInit, { type: 'upload_blob_init', size_hint_bytes: bytes.length, request_id: 'image-upload' });
});

test('the bridge passes a document upload through with its purpose and name', async () => {
  const h = handlers();
  const reply = await h.upload(documentPayload());
  assert.equal(reply.ok, true);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].payload.purpose, 'chat_attachment');
  assert.equal(h.calls[0].payload.filename, 'Fixture plan.pdf');
  assert.deepEqual(h.calls[0].payload.data, bytes);
});

test('a half-formed document request is refused and never goes up as a plain upload', async () => {
  for (const payload of [
    documentPayload({ filename: undefined }), documentPayload({ filename: '' }), documentPayload({ filename: 7 }),
    documentPayload({ purpose: undefined }), documentPayload({ purpose: 'agent_publication' }),
    { dataBase64: bytes.toString('base64'), filename: 'Fixture plan.pdf' },
    { dataBase64: bytes.toString('base64'), purpose: 'chat_attachment' },
  ]) {
    const h = handlers();
    const reply = await h.upload(payload);
    assert.equal(reply.ok, false, JSON.stringify(payload));
    assert.equal(reply.error, 'File upload request is invalid.');
    assert.equal(h.calls.length, 0, 'no upload at all, plain or managed');
  }
});

test('bridge size and data errors are worded for images and documents alike', async () => {
  const h = handlers();
  const tooLong = await h.upload(documentPayload({ dataBase64: 'A'.repeat(Math.ceil(25 * 1024 * 1024 / 3) * 4 + 4) }));
  assert.equal(tooLong.error, 'Only images or supported documents up to 25 MiB are supported.');
  const notBase64 = await h.upload(documentPayload({ dataBase64: 'not base64!' }));
  assert.equal(notBase64.error, 'Only images or supported documents up to 25 MiB are supported.');
  const empty = await h.upload(documentPayload({ dataBase64: '' }));
  assert.equal(empty.error, 'File data is empty, invalid or exceeds 25 MiB.');
  const emptyImage = await h.upload({ dataBase64: '' });
  assert.equal(emptyImage.error, 'File data is empty, invalid or exceeds 25 MiB.');
  assert.equal(h.calls.length, 0);
});

for (const [code, text] of Object.entries(REFUSALS)) {
  test(`a daemon ${code} refusal of a document upload reads as a sentence and is not retried`, async () => {
    const h = handlers({ uploadBlob: async () => { throw { type: 'upload_blob_init.error', error_code: code, error: `fixture ${code}` }; } });
    const reply = await h.upload(documentPayload());
    assert.equal(reply.ok, false);
    assert.equal(reply.code, code);
    assert.equal(reply.error, text);
    assert.equal(h.calls.length, 1, 'one managed upload, no plain fallback');
    assert.equal(h.calls[0].payload.purpose, 'chat_attachment');
  });

  test(`a daemon ${code} refusal of a document send reads as a sentence`, async () => {
    const h = handlers({ sendMessage: async () => { throw { type: 'send.error', error_code: code, error: `fixture ${code}` }; } });
    const reply = await h.send([imageDescriptor, documentDescriptor]);
    assert.equal(reply.ok, false);
    assert.equal(reply.error, text);
  });
}

test('a refused document send still tells its phase, as every send does', async () => {
  const h = handlers({ sendMessage: async () => { throw { type: 'send.error', error_code: 'attachment_missing', error: 'fixture', phase: 'not_started' }; } });
  for (const attachments of [[documentDescriptor], [imageDescriptor]]) assert.equal((await h.send(attachments)).phase, 'not_started');
});

test('an image upload refusal keeps today’s text', async () => {
  const h = handlers({ uploadBlob: async () => { throw { error_code: 'attachment_invalid', error: 'fixture image refusal' }; } });
  const reply = await h.upload({ dataBase64: bytes.toString('base64') });
  assert.equal(reply.error, 'fixture image refusal');
});

test('where the host knows the viewer, only the operator may upload or send a document', async () => {
  const operator = { id: 'operator-tab' }, other = { id: 'other-tab' };
  const authorizeOperatorDocuments = sender => sender === operator;
  const h = handlers({ authorizeOperatorDocuments });

  const refusedUpload = await h.upload(documentPayload(), other);
  assert.equal(refusedUpload.ok, false);
  assert.equal(refusedUpload.error, 'Only the operator can send files.');
  for (const attachments of [[documentDescriptor], [imageDescriptor, documentDescriptor],
    [{ ...imageDescriptor, upload_id: 'upload-fixture-2' }], [{ key: 'c'.repeat(64), mime: 'text/csv' }]]) {
    const refusedSend = await h.send(attachments, other);
    assert.equal(refusedSend.ok, false);
    assert.equal(refusedSend.error, 'Only the operator can send files.');
  }
  assert.equal(h.calls.length, 0);

  assert.equal((await h.upload({ dataBase64: bytes.toString('base64') }, other)).ok, true, 'images keep today’s rule');
  assert.equal((await h.send([imageDescriptor], other)).ok, true);
  assert.equal((await h.send([], other)).ok, true);
  assert.equal((await h.upload(documentPayload(), operator)).ok, true);
  assert.equal((await h.send([imageDescriptor, documentDescriptor], operator)).ok, true);
  assert.deepEqual(h.calls.map(call => call.type), ['uploadBlob', 'sendMessage', 'sendMessage', 'uploadBlob', 'sendMessage']);
});

test('where the host does not know the viewer, documents keep today’s rule', async () => {
  const h = handlers();
  assert.equal((await h.upload(documentPayload())).ok, true);
  assert.equal((await h.send([documentDescriptor])).ok, true);
  assert.equal(h.calls.at(-1).payload.attachments[0].upload_id, 'upload-fixture-1');
});
