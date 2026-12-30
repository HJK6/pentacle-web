'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createThreadChat } = require('../renderer/next/thread_chat');

const choice = { hostId: 'local', provider: 'claude', model: 'claude-opus-5-6', effort: 'high', catalogVersion: 'v2', resolutionSource: 'catalog', idempotencyKey: 'first' };
function setup(reply) {
  const saved = new Map(), sent = [];
  const tx = { get: async key => saved.get(key), put: async (key, value) => { saved.set(key, value); } };
  const chat = createThreadChat({ namespace: 'n', store: { transact: work => work(tx) },
    cc: { threadSpawn: async (_, frame) => { sent.push(frame); return reply(frame); } } });
  return { chat, sent };
}

for (const code of ['claude_folder_trust_required', 'claude_permission_mode_required', 'codex_sign_in_required']) {
  test(`a start that needs the person first says what to do: ${code}`, async () => {
    const words = 'Do this in a terminal: run it. Then try again.';
    const { chat } = setup(frame => ({ type: frame.type + '.error', request_id: frame.request_id, error_code: code, error: `${code}: ${words}` }));
    await assert.rejects(chat.start(choice), error => {
      assert.equal(error.message, words);
      assert.equal(error.rejected, true); // Nothing was started, so another choice is free.
      return true;
    });
  });
}

test('any other refusal, and one for another request, stays an unconfirmed start without the words of the service', async () => {
  for (const reply of [frame => ({ type: frame.type + '.error', request_id: frame.request_id, error_code: 'thread_spawn_pending', error: 'thread_spawn_pending' }),
    frame => ({ type: frame.type + '.error', request_id: 'other', error_code: 'codex_sign_in_required', error: 'codex_sign_in_required: words' }),
    frame => ({ type: frame.type + '.error', request_id: frame.request_id, error_code: 'codex_sign_in_required', error: 'other' })]) {
    await assert.rejects(setup(reply).chat.start(choice), error => {
      assert.equal(error.message, 'Thread start unconfirmed');
      assert.equal(error.rejected, undefined);
      return true;
    });
  }
});
