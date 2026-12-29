'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createThreadOutbox } = require('../renderer/next/thread_outbox');
const { createThreadDraftQueue } = require('../renderer/next/thread_draft_queue');
const { createThreadActions } = require('../renderer/next/thread_actions');
const { mountThreadComposer } = require('./fixtures/thread_action_composer');
const wire = require('../pentacle-chat-core/tests/fixtures/thread-wire-v1.json');
const flush = () => new Promise(resolve => setImmediate(resolve));
function storeFixture() {
  const data = new Map(); let tail = Promise.resolve();
  return { data, transact(fn) { const work = tail.then(async () => { const next = new Map([...data].map(([k, v]) => [k, structuredClone(v)]));
    const result = await fn({ get: async key => next.get(key), put: async (key, value) => next.set(key, structuredClone(value)) });
    data.clear(); for (const [key, value] of next) data.set(key, value); return result; }); tail = work.catch(() => {}); return work; } };
}
const original = () => ({ thread_id: wire.show.thread_id, request_id: 'original', input: 'saved original', expected_lead: wire.show.append_target });

async function fixture(namespace, store = storeFixture()) {
  const dom = new JSDOM('<div id="host"></div>'), frames = []; let known = 'unknown', reads = 0;
  const box = createThreadOutbox({ store, scope: namespace, clientId: 'client' });
  const draftQueue = createThreadDraftQueue({ namespace, outbox: box });
  const actions = createThreadActions({ outbox: box, isCurrent: () => true, nextId: () => `status-${++reads}`,
    transport: async (prefix, payload) => { frames.push({ prefix, payload });
      if (prefix.endsWith('.status')) return { type: 'thread_ledger.thread.append.status.ok', thread_id: payload.thread_id,
        request_id: payload.request_id, original_request_id: payload.original_request_id, state: known, ...(known !== 'unknown' && { dispatch_id: 'dispatch' }) };
      if (prefix.endsWith('.pending.v2')) return { type: prefix + '.ok', thread_id: payload.thread_id, request_id: payload.request_id, pending: [], next_key: null };
      if (prefix.endsWith('.append.v2')) return { type: prefix + '.ok', thread_id: payload.thread_id, request_id: payload.request_id, state: 'saved', dispatch_id: 'dispatch' };
      return { type: 'thread_ledger.thread.append.v1.ok', thread_id: payload.thread_id, request_id: payload.request_id,
        state: 'admitted', dispatch_id: 'dispatch' }; } });
  const mount = extra => mountThreadComposer(dom.window.document.querySelector('#host'), {
    thread: { id: wire.show.thread_id, title: 'Existing' }, outbox: box, draftQueue, actions, env: dom.window,
    isCurrent: () => true, getShow: async () => wire.show, makeIntent: (id, input, show) => ({ thread_id: id,
      request_id: 'new', input, expected_lead: show.append_target }), ...extra });
  return { dom, store, box, frames, mount, know: state => { known = state; } };
}

const card = x => x.dom.window.document.querySelector('.thread-recovery-card');
const retry = async x => { [...card(x).querySelectorAll('button')].find(item => item.textContent === 'Retry').click(); for (let i = 0; i < 8; i++) await flush(); };
const boxOf = x => x.dom.window.document.querySelector('[data-next-message]');

test('an unstarted message waits for Retry, also after reopening, and leaves with its original ID', async t => {
  const x = await fixture('resume-original'); const intent = original();
  const version = await x.box.saveDraft(intent.thread_id, intent.input);
  await x.box.persistConfirmedIntent(intent, { confirmed: true, draftVersion: version });
  await (await x.mount()).dispose();
  const view = await x.mount(); t.after(async () => { await view.dispose(); x.dom.window.close(); });
  await flush(); assert.equal(x.frames.length, 0);
  assert.match(card(x).textContent, /Not delivered/); assert.equal(boxOf(x).value, '');
  await retry(x);
  assert.equal(boxOf(x).value, '', 'the words never go back into the box');
  const appends = x.frames.filter(frame => frame.prefix.endsWith('.v1'));
  assert.equal(appends.length, 1); assert.deepEqual(appends[0].payload, { ...appends[0].payload, ...intent });
});

test('Retry leaves a newer draft alone', async t => {
  const x = await fixture('resume-newer'), intent = original();
  const version = await x.box.saveDraft(intent.thread_id, intent.input);
  await x.box.persistConfirmedIntent(intent, { confirmed: true, draftVersion: version });
  await x.box.saveDraft(intent.thread_id, 'newer draft');
  const view = await x.mount(); t.after(async () => { await view.dispose(); x.dom.window.close(); });
  await retry(x);
  assert.equal(boxOf(x).value, 'newer draft'); assert.equal(await x.box.readDraft(intent.thread_id), 'newer draft');
  assert.deepEqual(x.frames.filter(frame => frame.prefix.endsWith('.v1')).map(frame => frame.payload.input), [intent.input]);
});

async function refusedMessage(scope) {
  const x = await fixture(scope), intent = original();
  await x.box.persistConfirmedIntent(intent, { confirmed: true });
  await x.box.markTransportStarted({ threadId: intent.thread_id, requestId: intent.request_id });
  await x.box.recordRefusal({ threadId: intent.thread_id, requestId: intent.request_id,
    response: { type: 'thread_ledger.thread.append.v1.error', request_id: intent.request_id, error_code: 'thread_public_append_stale_lead' } });
  return { ...x, intent };
}
const nextLead = { stream_id: 'lead-b', generation: 'gen-b' };
const nextShow = { ...wire.show, lead: nextLead, append_target: nextLead };

test('Retry of a message refused after a lead change asks the service first and then goes to the current lead', async t => {
  const x = await refusedMessage('refused-moved');
  const view = await x.mount({ getShow: async () => nextShow }); t.after(async () => { await view.dispose(); x.dom.window.close(); });
  await flush(); assert.equal(x.frames.length, 0, 'nothing happens without Retry');
  await retry(x);
  assert.deepEqual(x.frames.slice(0, 2).map(frame => frame.prefix), ['thread_ledger.thread.append.status', 'thread_ledger.thread.append.v1']);
  const sent = x.frames[1].payload;
  assert.deepEqual([sent.input, sent.expected_lead, sent.retry_of], [x.intent.input, nextLead, undefined]);
  assert.notEqual(sent.request_id, x.intent.request_id);
  assert.deepEqual((await x.box.listIntents(x.intent.thread_id)).map(item => item.intent.request_id), [sent.request_id]);
  assert.equal(boxOf(x).value, '');
  await assert.rejects(x.box.replaceUnsent({ threadId: x.intent.thread_id, originalRequestId: x.intent.request_id,
    intent: { ...original(), request_id: 'other-tab' }, confirmed: true }), /claimed/);
});

test('a refused message that the service knows after all is never sent again', async t => {
  const x = await refusedMessage('refused-known'); x.know('delivered');
  const view = await x.mount({ getShow: async () => nextShow }); t.after(async () => { await view.dispose(); x.dom.window.close(); });
  await retry(x);
  assert.equal(x.frames.filter(frame => frame.prefix.endsWith('.v1')).length, 0);
  assert.match(card(x).textContent, /Sent$/);
});

for (const kind of ['refused', 'unstarted']) test(`Retry of an ${kind} old message uses the format its thread has now`, async t => {
  const x = kind === 'refused' ? await refusedMessage('to-record-refused') : { ...await fixture('to-record-unstarted'), intent: original() };
  if (kind === 'unstarted') await x.box.persistConfirmedIntent(x.intent, { confirmed: true });
  const view = await x.mount({ recordEnabled: true, pendingEnabled: true, getShow: async () => ({ ...wire.show, append_protocol: 'composite_v2', lead: null, lead_qualifies: false, append_target: null }),
    makeIntent: (thread_id, input) => ({ type: 'thread_ledger.thread.append.v2', thread_id, request_id: 'record', input }) });
  t.after(async () => { await view.dispose(); x.dom.window.close(); });
  await retry(x); for (let i = 0; i < 8; i++) await flush();
  assert.deepEqual(x.frames.filter(frame => /append\.v[12]$/.test(frame.prefix)).map(frame => [frame.prefix, frame.payload.input, frame.payload.request_id]),
    [['thread_ledger.thread.append.v2', x.intent.input, 'record']]);
  assert.deepEqual(await x.box.listIntents(x.intent.thread_id), []);
  assert.deepEqual((await x.box.records.list(x.intent.thread_id)).map(row => [row.intent.request_id, row.state]), [['record', 'saved']]);
  await assert.rejects(x.box.markTransportStarted({ threadId: x.intent.thread_id, requestId: x.intent.request_id }), 'another tab cannot start the old copy');
});

test('legacy intent without a started marker is ambiguous and never resumable', async () => {
  const x = await fixture('resume-legacy'), intent = original();
  await x.box.persistConfirmedIntent(intent, { confirmed: true });
  for (const value of x.store.data.values()) if (value?.intent?.request_id === intent.request_id) delete value.dispatch_started;
  assert.equal((await x.box.listIntents(intent.thread_id))[0].started, true);
  assert.equal(await x.box.readUnstarted(intent.thread_id, intent.request_id), null); assert.equal(x.frames.length, 0);
  x.dom.window.close();
});

async function interruptedRetry(t, suffix) {
  const scope = 'retry-' + suffix;
  const x = await fixture(scope), intent = original(), threadId = intent.thread_id;
  const second = createThreadOutbox({ store: x.store, scope, clientId: 'client' });
  const read = statusRequestId => ({ threadId, originalRequestId: intent.request_id, statusRequestId });
  const result = (statusRequestId, state = 'not_delivered', dispatch = 'dispatch-a') => ({
    ...read(statusRequestId), response: { type: 'thread_ledger.thread.append.status.ok', thread_id: threadId,
      original_request_id: intent.request_id, request_id: statusRequestId, state,
      ...(state === 'unknown' ? {} : { dispatch_id: dispatch }) },
  });
  await x.box.persistConfirmedIntent(intent, { confirmed: true });
  await x.box.markTransportStarted({ threadId, requestId: intent.request_id });
  await x.box.reserveStatusRead(read('read-a'));
  await second.reserveStatusRead(read('read-b'));
  await x.box.recordStatus(result('read-a'));
  await x.box.persistConfirmedRetry({ ...result('read-a'), confirmed: true, newRequestId: 'successor' });
  // Close the first tab before transport starts. A second tab still has a read in flight.
  x.box.invalidate();
  const reopened = await fixture(scope, x.store);
  t.after(() => { x.dom.window.close(); reopened.dom.window.close(); });
  return { ...reopened, second, result, threadId, intent };
}

test('matching late status from another tab preserves the one interrupted retry through Retry', async t => {
  const x = await interruptedRetry(t, 'same');
  await x.second.recordStatus(x.result('read-b'));
  const view = await x.mount();
  t.after(() => view.dispose());
  assert.equal(x.frames.length, 0);
  await retry(x);
  const sends = x.frames.filter(frame => frame.prefix.endsWith('.v1'));
  assert.equal(sends.length, 1);
  assert.equal(sends[0].payload.request_id, 'successor');
  assert.equal(sends[0].payload.retry_of, x.intent.request_id);
  assert.deepEqual(sends[0].payload.expected_lead, x.intent.expected_lead);
  assert.equal(sends[0].payload.input, x.intent.input);
  await assert.rejects(x.second.markTransportStarted({ threadId: x.threadId, requestId: 'successor' }));
});

for (const [state, dispatch] of [['unknown'], ['not_delivered', 'other'], ['answered'], ['delivered']]) {
  test('late ' + state + ' without matching evidence cannot start a retry', async t => {
    const x = await interruptedRetry(t, state);
    const late = x.second.recordStatus(x.result('read-b', state, dispatch));
    if (state === 'unknown') await late;
    else await assert.rejects(late, /conflicting/);
    await assert.rejects(x.box.markTransportStarted({ threadId: x.threadId, requestId: 'successor' }), /evidence/);
    assert.ok(await x.box.readUnstarted(x.threadId, 'successor'));
  });
}

test('returning to prior profile storage shows its old draft without sending it', async t => {
  const store = storeFixture();
  const first = await fixture('first', store);
  await first.box.saveDraft(wire.show.thread_id, 'still mine');
  first.dom.window.close();
  for (const [namespace, expected] of [['second', ''], ['first', 'still mine']]) {
    const current = await fixture(namespace, store);
    const view = await current.mount();
    t.after(() => current.dom.window.close());
    await flush();
    assert.equal(current.dom.window.document.querySelector('[data-next-message]').value, expected);
    await view.dispose();
    assert.deepEqual(current.frames, []);
  }
});
