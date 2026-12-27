const { test } = require('node:test');
const assert = require('node:assert/strict');
const chatStreamClient = require('../main/chat_stream_client');

function withFakeDaemon(replies, fn) {
  const original = chatStreamClient.sendCommand;
  const sent = [];
  chatStreamClient.sendCommand = async (payload, prefix, options) => {
    sent.push({ payload, prefix, options });
    return replies.shift();
  };
  return Promise.resolve(fn(sent)).finally(() => { chatStreamClient.sendCommand = original; });
}

test('designate binds the freshly read target generation and grant revision', () => withFakeDaemon([
  { type: 'assistant.lifecycle.ok', grant: { revision: 3 }, target: { session_generation: 'g-7', eligible: true } },
  { type: 'assistant.lifecycle.ok', code: 'consent_pending', intent: { request_id: 'designation-approval' } },
], async (sent) => {
  const reply = await chatStreamClient.lifecycleAuthority({ action: 'designate', targetStreamId: 'node-a:v2-a', reason: 'why' });
  assert.equal(reply.code, 'consent_pending');
  assert.equal(reply.intent.request_id, 'designation-approval');
  assert.deepEqual(sent[0].payload, { type: 'assistant.lifecycle', action: 'inspect', target_stream_id: 'node-a:v2-a' });
  assert.deepEqual(sent[1].payload, {
    type: 'assistant.lifecycle', action: 'designate', reason: 'why', expected_revision: 3,
    target_stream_id: 'node-a:v2-a', target_generation: 'g-7',
  });
  assert.equal(sent[1].prefix, 'assistant.lifecycle');
  assert.match(sent[1].options.requestId, /^[0-9a-f-]{36}$/);
  // No actor, role or credential claim rides the wire; the daemon derives them.
  for (const key of ['actor_kind', 'operator_principal', 'role', 'stream_token']) assert.equal(Object.hasOwn(sent[1].payload, key), false);
}));

test('revoke sends no target and inspect-only stops after the read', () => withFakeDaemon([
  { type: 'assistant.lifecycle.ok', grant: { revision: 5, stream_id: 'node-a:v2-a' } },
  { type: 'assistant.lifecycle.ok', code: 'consent_pending', intent: { request_id: 'revocation-approval' } },
  { type: 'assistant.lifecycle.ok', grant: { revision: 5 } },
], async (sent) => {
  const reply = await chatStreamClient.lifecycleAuthority({ action: 'revoke', reason: 'stop' });
  assert.equal(reply.code, 'consent_pending');
  assert.equal(reply.intent.request_id, 'revocation-approval');
  assert.deepEqual(sent[1].payload, { type: 'assistant.lifecycle', action: 'revoke', reason: 'stop', expected_revision: 5 });
  await chatStreamClient.lifecycleAuthority({ action: 'inspect' });
  assert.equal(sent.length, 3);
}));

test('consent status reads the requested intent without a lifecycle mutation', () => withFakeDaemon([
  { type: 'consent.status.ok', intent: { request_id: 'approval', state: 'approved' } },
], async (sent) => {
  const reply = await chatStreamClient.lifecycleAuthority({ action: 'consent-status', requestId: 'approval' });
  assert.equal(reply.intent.state, 'approved');
  assert.deepEqual(sent[0].payload, { type: 'consent.status', intent_id: 'approval' });
  assert.equal(sent.length, 1);
}));

// Exercise the actual renderer function without booting its unrelated UI.
