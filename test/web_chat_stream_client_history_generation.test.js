'use strict';

// History replies name the lifecycle generation the daemon read them from.
// Main keeps that label through chunk assembly and onto the forwarded frame;
// an older daemon's reply keeps its existing shape.

const assert = require('node:assert/strict');
const test = require('node:test');
const client = require('../main/chat_stream_client');

const STREAM = 'fixture:history';

function event(seq) {
  return { stream_id: STREAM, daemon_seq: seq, kind: 'USER', text: `row ${seq}`, timestamp: '2026-11-29T00:00:00Z' };
}

// Replay daemon frames through the real response handler, as the socket would.
function stubDaemon(t, frames) {
  const forwarded = [];
  const socket = client._ws;
  const connected = client.connected;
  const originalEvents = client._events;
  const originalForward = client._forwardFrame;
  client._events = [];
  client.connected = true;
  client._ws = {
    readyState: 1,
    terminate() {},
    send(raw) {
      const request = JSON.parse(raw);
      assert.equal(request.stream_id, STREAM);
      stubDaemon.lastRequestId = request.request_id;
      setImmediate(() => {
        for (const frame of frames) client._handleCommandResponse({
          request_id: request.request_id, stream_id: request.stream_id, ...frame,
        });
      });
    },
  };
  client._forwardFrame = frame => { forwarded.push(frame); };
  t.after(() => {
    client._ws = socket;
    client.connected = connected;
    client._forwardFrame = originalForward;
    client._events = originalEvents;
  });
  return forwarded;
}

test('a direct reply carries its session generation to the caller and the forwarded frame', async t => {
  const forwarded = stubDaemon(t, [
    { type: 'request_stream_events.ok', events: [event(1), event(2)], complete: true, session_generation: 'gen-1' },
  ]);
  const result = await client.requestStreamEvents({ streamId: STREAM, limit: 2 });
  assert.equal(result.ok, true);
  assert.equal(result.session_generation, 'gen-1');
  assert.deepEqual(forwarded, [{ type: 'stream_events', stream_id: STREAM, events: [event(1), event(2)], limit: 2, session_generation: 'gen-1' }]);
});

test('an assembled chunked reply keeps the generation of its frames', async t => {
  const forwarded = stubDaemon(t, [
    { type: 'request_stream_events.chunk', events: [event(3)], complete: false, session_generation: 'gen-1' },
    { type: 'request_stream_events.chunk', events: [event(2)], complete: false, session_generation: 'gen-1' },
    { type: 'request_stream_events.ok', events: [], complete: true, session_generation: 'gen-1' },
  ]);
  const result = await client.requestStreamEvents({ streamId: STREAM, limit: 2, chunkLimit: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.received, 2);
  assert.equal(result.session_generation, 'gen-1');
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].session_generation, 'gen-1');
  assert.deepEqual(forwarded[0].events.map(row => row.daemon_seq), [3, 2]);
});

test('an empty complete reply still reports its generation', async t => {
  const forwarded = stubDaemon(t, [
    { type: 'request_stream_events.ok', events: [], complete: true, session_generation: 'gen-2' },
  ]);
  const result = await client.requestStreamEvents({ streamId: STREAM, limit: 0 });
  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.equal(result.session_generation, 'gen-2');
  assert.deepEqual(forwarded, []);
});

test('an older daemon reply without a generation keeps its existing shape', async t => {
  const forwarded = stubDaemon(t, [
    { type: 'request_stream_events.ok', events: [event(5)], complete: true },
  ]);
  const result = await client.requestStreamEvents({ streamId: STREAM, limit: 1 });
  assert.equal(result.ok, true);
  assert.equal(Object.hasOwn(result, 'session_generation'), false);
  assert.deepEqual(forwarded, [{ type: 'stream_events', stream_id: STREAM, events: [event(5)], limit: 1 }]);
});

test('a terminal error after a chunk clears the buffered chunk and reports failure', async t => {
  const forwarded = stubDaemon(t, [
    { type: 'request_stream_events.chunk', events: [event(7)], complete: false, session_generation: 'gen-1' },
    { type: 'request_stream_events.error', error_code: 'internal_error', error: 'request_stream_events session lifecycle changed' },
  ]);
  const result = await client.requestStreamEvents({ streamId: STREAM, limit: 2, chunkLimit: 1 });
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, 'session_generation'), false);
  assert.equal(client._streamEventChunks.has(stubDaemon.lastRequestId), false);
  assert.deepEqual(forwarded, []);
});
