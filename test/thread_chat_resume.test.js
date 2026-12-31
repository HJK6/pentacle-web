'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreadChat, registeredSendGuard } = require('../renderer/next/thread_chat');
const { openThreadIndexedStore } = require('../renderer/next/thread_indexed_store');
const { fakeIndexedDB } = require('./helpers/thread_indexed_db');
const wire = require('../pentacle-chat-core/tests/fixtures/thread-wire-v1.json');

const threadId = wire.show.thread_id, namespace = 'd'.repeat(64);
const original = { stream_id: 'fixture:chat', generation: 'first' };
const resumed = { ...original, generation: 'second' };
const other = { stream_id: 'fixture:other', generation: 'third' };
function show(chat) {
  const reply = { ...wire.show, chat, lead: chat, lead_qualifies: true };
  delete reply.append_protocol;
  delete reply.append_target;
  return reply;
}

async function fixture(t) {
  const options = { indexedDB: fakeIndexedDB(), name: 'thread-chat-restart' };
  const writes = [];
  let current = show(original);
  async function open(connectionGeneration) {
    const store = await openThreadIndexedStore(options);
    t.after(() => store.close());
    const cc = {
      threadScopeGet: async () => ({ namespace, connectionGeneration }),
      threadShow: async () => current,
    };
    const session = createThreadChat({ namespace, store, cc });
    async function resolve(isCurrent = () => true) {
      const reply = await cc.threadShow(namespace, threadId, 'composite_v2');
      return (await session.resolve(threadId, reply, isCurrent)).chat;
    }
    function prepare(chat, text) {
      const verify = registeredSendGuard({ cc, namespace, threadId, streamId: chat.stream_id, generation: chat.generation });
      return async () => {
        await verify();
        writes.push([text, verify.registration.generation]);
      };
    }
    return { resolve, prepare, close: store.close };
  }
  const first = await open('1');
  const bound = await first.resolve();
  assert.deepEqual(bound, original);
  await first.prepare(bound, 'before restart')();
  const pending = first.prepare(bound, 'old retry');
  first.close();
  const second = await open('2');
  return { ...second, writes, pending, replace(reply) { current = reply; } };
}

for (const [who, next] of [['a new run of the same agent', resumed], ['a new agent', other]])
  test(`the page follows the service to ${who}, and an old send stays fenced`, async t => {
    const f = await fixture(t);
    f.replace(show(next));
    const target = await f.resolve();
    assert.deepEqual(target, next);
    await assert.rejects(f.pending(), /Not sent/);
    await f.prepare(target, 'after the change')();
    assert.deepEqual(f.writes, [['before restart', 'first'], ['after the change', next.generation]]);
    assert.deepEqual(await f.resolve(), next);
  });

test('only the lead of an open thread is followed, and never by a late answer', async t => {
  const f = await fixture(t);
  for (const change of [{ lead_qualifies: false }, { lead: original }, { lead: other }, { state: 'finished' }, { state: 'closed' },
    { canonical_thread_id: 'other', merged_into: 'other' }, { chat: null }, { chat: { ...resumed, generation: ' ' } }]) {
    f.replace({ ...show(resumed), ...change });
    assert.equal(await f.resolve(), null);
  }
  f.replace(show(resumed));
  assert.equal(await f.resolve(() => false), null);
  f.replace(show(original));
  assert.deepEqual(await f.resolve(() => false), original, 'the saved agent is still the first one');
});

test('losing the active selection during the receipt update aborts the transaction', async t => {
  const f = await fixture(t);
  f.replace(show(resumed));
  let checks = 0;
  await assert.rejects(f.resolve(() => ++checks === 1), /Thread binding changed/);
  f.replace(show(original));
  assert.deepEqual(await f.resolve(), original);
  assert.deepEqual(f.writes, [['before restart', 'first']]);
});
