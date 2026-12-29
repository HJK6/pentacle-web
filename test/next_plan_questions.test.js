'use strict';

// W1. Only prompt.status carries the original plan. Deliver every other
// question through the reduced notification / prompt.list projections.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { createQuestions } = require('../renderer/next/questions');
const { createQuestionNotifications } = require('../renderer/next/question_notifications');
const { mountThreadPanel } = require('../renderer/next/thread_panel');
const { createThreadShellBoundary } = require('../renderer/next/thread_shell_boundary');
const { installSharedChatView } = require('./fixtures/shared_chat_view.cjs');
const { row } = require('./fixtures/thread_review.cjs');
const { deferred } = require('./helpers/fake_microphone');
const wire = require('../pentacle-chat-core/tests/fixtures/thread-wire-v1.json');

const bytes = fs.readFileSync(path.join(__dirname, 'fixtures', 'plan_fixtures_v1.json'));
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '78f4f333c7bf03cb7dc2e8f6d52f8f40d22614f299e4d49164ef2ea8b7a4407d');
const F = JSON.parse(bytes.toString('utf8'));
const original = F.first.question_id;
const replacement = F.replacement.question_id;
const words = F.conditional.notification_resolve.custom_text;
const threadId = wire.show.thread_id;
const scope = { namespace: 'a'.repeat(64), connectionGeneration: '1' };
const own = '.next-question-own';
const send = '.next-question-send';
const skip = '.next-question-skip';
const choice = value => '[data-option-value="' + value + '"]';
const readLabel = /Read full plan/i;

function record(source = F.first) {
  return { ...structuredClone(source), producer_stream_id: 'fixture:v2-lead',
    current_thread_id: threadId, origin_thread_id: threadId, answer: null, snoozed_until: null };
}

function reduced(q) {
  const listed = structuredClone(q);
  const card = listed.envelope.card;
  if (card?.plan) delete card.plan.markdown;
  return listed;
}

function notice(q) {
  const { envelope, question_id, producer_stream_id, state, notification_id } = reduced(q);
  return { notification_id, producer: 'agent_question.v1', state, title: envelope.title, body: envelope.body,
    actions: [{ kind: 'yes_no' }], answer_to_stream_id: producer_stream_id,
    question: { ...envelope, question_id, producer_stream_id, state, spec_id: null, snoozed_until: q.snoozed_until } };
}

async function until(read, label) {
  const end = Date.now() + 2500;
  do {
    const found = read();
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 5));
  } while (Date.now() < end);
  assert.fail('Timed out waiting for ' + label);
}

const tick = () => new Promise(resolve => setImmediate(resolve));
// Long enough for a finished read to have drawn whatever it wrongly would.
const drawn = () => new Promise(resolve => setTimeout(resolve, 60));

function setup(t, { q = record(), status, resolve } = {}) {
  const dom = new JSDOM('<main><section class="lanes-card"><div class="seat-face lanes-face" hidden></div><div class="seat-face questions-face"></div></section><section id="threads" class="thread-card"></section></main>',
    { url: 'https://review.invalid/', pretendToBeVisual: true });
  const env = dom.window;
  if (!env.crypto.subtle) Object.defineProperty(env.crypto, 'subtle', { value: webcrypto.subtle });
  const doc = env.document;
  const $ = (selector, root = doc) => root.querySelector(selector);
  const button = (pattern, root = bart) => [...root.querySelectorAll('button')].find(b => pattern.test(b.textContent.trim()));
  const bart = $('.questions-face');
  const reads = [], answers = [], later = [];
  const harness = { q, more: [], status, resolve, reads, answers, later, env, doc, bart, $, button };
  const list = () => [harness.q, ...harness.more].filter(Boolean).map(reduced);
  const thread = () => row(threadId, { question_ids: list().map(item => item.question_id) }, 'Trail maps');
  const cc = {
    threadScopeGet: async () => scope,
    threadList: async () => ({ ...wire.list, view: 'open_attention', threads: [thread()] }),
    threadShow: async () => ({ ...wire.show, ...thread(), lead: null, lead_qualifies: false,
      append_protocol: undefined, append_target: null, waiting_for_operator: thread().rolling.question_ids }),
    threadTimeline: async () => ({ type: 'thread_ledger.timeline.ok', entries: [], next_key: null }),
    promptList: async () => ({ ok: true, type: 'prompt.list.ok', questions: list() }),
    notificationList: async () => ({ ok: true, notifications: list().map(notice) }),
    async threadQuestion(namespace, id, request_id) {
      reads.push({ namespace, id, request_id });
      const question = structuredClone([harness.q, ...harness.more].find(item => item?.question_id === id));
      if (namespace !== scope.namespace || !request_id || !question) throw new Error('Unknown question');
      const reply = { ok: true, type: 'prompt.status.ok', request_id, question };
      return harness.status ? harness.status(reply) : reply;
    },
    async notificationResolve(id, kind, payload) {
      answers.push(structuredClone({ id, kind, payload }));
      return harness.resolve ? harness.resolve() : { ok: true };
    },
    async promptSnooze(args) { later.push(args); return { ok: true }; },
  };
  let controller, panel;
  const store = createQuestionNotifications(() => controller?.update({ notifications: store.values() }), { promptList: cc.promptList });
  store.ingest([notice(q)]);
  controller = createQuestions({ document: doc, cc, notificationStore: store,
    notifications: store.values(), storage: null, receiptMs: 300 });
  t.after(async () => { await panel?.destroy(); controller.dispose(); env.close(); });
  const unmount = controller.mountCard(bart);
  controller.openCard();
  return Object.assign(harness, {
    controller, unmount,
    addNotice(next) { store.ingest([notice(next)]); },
    async replace(next) {
      harness.q = next;
      await store.refreshIdentities();
      controller.showQuestion(next.question_id);
    },
    async openThreads() {
      installSharedChatView(env);
      const data = new Map();
      panel = await mountThreadPanel($('#threads'), { env, cc, questionController: () => controller,
        boundary: createThreadShellBoundary({ readScope: cc.threadScopeGet }),
        openStore: async () => ({ close() {}, transact: async fn => fn({ get: async key => data.get(key),
          put: async (key, value) => data.set(key, structuredClone(value)) }) }) });
    },
    type(value, root = bart) {
      const field = $(own, root);
      assert.equal(field.disabled, false);
      field.value = value;
      field.dispatchEvent(new env.Event('input', { bubbles: true }));
    },
    async ready(root = bart) {
      assert.ok(button(readLabel, root), 'Read full plan is present on ' + root.className);
      await until(() => $(choice('approve'), root)?.disabled === false && $(own, root)?.disabled === false,
        'enabled decision in ' + root.className);
    },
  });
}

function assertGated(s, root = s.bart) {
  for (const selector of [choice('approve'), choice('revise'), own, skip, send]) {
    assert.equal(s.$(selector, root)?.matches(':disabled'), true, selector + ' must wait for the exact status');
  }
  assert.equal(s.button(/^Later$/, root)?.disabled, false, 'Later stays available');
  assert.equal(s.$('.next-question-sent', root), null);
}

function expectResolve(s, fields, q = F.first) {
  assert.deepEqual(s.answers, [{ id: q.notification_id, kind: 'yes_no',
    payload: { ...fields, submit: true, plan_revision: q.envelope.card.plan.revision } }]);
}

test('the reduced card keeps Read full plan and blocks every answer until the exact status arrives', async t => {
  const gate = deferred();
  const s = setup(t, { status: async reply => { await gate.promise; return reply; } });
  assert.deepEqual(notice(s.q).question.card, F.list_card);
  assert.ok(s.button(readLabel), 'Read full plan is missing from the decision');
  assertGated(s);
  await until(() => s.reads.length, 'authorized status read');
  assert.ok(s.reads.every(read => read.namespace === scope.namespace && read.id === original && read.request_id));
  s.$(choice('approve')).click();
  s.$(skip).click();
  s.$(send).click();
  assertGated(s);
  assert.deepEqual(s.answers, []);
  assert.doesNotMatch(s.bart.textContent, /South loop/);
  gate.resolve();
  await s.ready();
  assert.equal(s.$(skip).disabled, false);
  assert.equal(s.$(send).disabled, true, 'no preselected consent');
  assert.equal(s.$('.question-plan-reader'), null);
  assert.deepEqual(s.answers, []);
});

for (const [reason, corrupt] of [
  ['refused', () => ({ ok: false, type: 'prompt.status.error', error_code: 'scope_denied' })],
  ['offline', () => { throw new Error('offline'); }],
  ['unrelated status response', reply => { reply.request_id = 'different-request'; return reply; }],
  ['other question with identical plan', reply => { reply.question.question_id = 'q-other'; return reply; }],
  ['other notification with identical plan', reply => { reply.question.notification_id = 'n-other'; return reply; }],
  ['closed question', reply => { reply.question.state = 'answered'; return reply; }],
  ['wrong revision', reply => { reply.question.envelope.card.plan = F.examples.changed; return reply; }],
  ['list card without Markdown', reply => { reply.question.envelope.card = F.list_card; return reply; }],
  ['bytes inconsistent with revision', reply => { reply.question.envelope.card.plan = F.invalid.wrong_revision; return reply; }],
]) {
  test(reason + ' leaves the card gated and Try again reads the correct question again', async t => {
    const s = setup(t, { status: corrupt });
    const retry = await until(() => s.button(/^Try again$/), 'plan retry after ' + reason);
    assertGated(s);
    assert.doesNotMatch(s.doc.body.textContent, /South loop/);
    assert.equal(s.$('.question-plan-reader'), null);
    const count = s.reads.length;
    assert.ok(count > 0);
    s.status = null;
    retry.click();
    await s.ready();
    assert.ok(s.reads.length > count);
    assert.deepEqual(s.answers, []);
  });
}

test('a plan that is being read shows a ring, and a failed read only Try again', async t => {
  const gate = deferred();
  const s = setup(t, { status: async () => { await gate.promise; throw new Error('offline'); } });
  await until(() => s.$('.nq-plan .next-ring'), 'the ring');
  assert.equal(s.$('.nq-plan-words').textContent, 'Read full plan');
  gate.resolve();
  await until(() => s.button(/^Try again$/), 'the failed read');
  assert.equal(s.$('.nq-plan .next-ring'), null);
  assert.equal(s.$('.nq-plan-problem').textContent, 'Try again');
});

test('Later is a snooze even when the plan cannot be fetched', async t => {
  const s = setup(t, { status: () => { throw new Error('offline'); } });
  await until(() => s.button(/^Try again$/), 'failed read');
  assertGated(s);
  s.button(/^Later$/).click();
  s.$('.next-question-later .next-question-actions button').click();
  await until(() => s.controller.getSnapshot().snoozed.some(item => item.id === original), 'Later placement');
  assert.equal(s.later.length, 1);
  assert.deepEqual(Object.keys(s.later[0]).sort(), ['question_id', 'until']);
  assert.equal(s.later[0].question_id, original);
  assert.ok(Date.parse(s.later[0].until) > Date.now());
  assert.deepEqual(s.answers, []);
});

for (const [name, value, text, expected] of [
  ['Approve', 'approve', '', { selections: ['approve'] }],
  ['Request changes', 'revise', '', { selections: ['revise'] }],
  ['Reject', 'reject', '', { selections: ['reject'] }],
  ['custom answer', null, 'Please wait.', { custom_text: 'Please wait.' }],
  ['qualified approval', 'approve', words, { selections: ['approve'], custom_text: words }],
  ['Skip', null, '', { custom_text: 'Skipped by operator' }],
]) {
  test(name + ' pins the original revision without requiring the reader to open', async t => {
    const q = record();
    if (value === 'reject') q.envelope.options.push({ label: 'Reject', value });
    const s = setup(t, { q });
    await s.ready();
    if (value) s.$(choice(value)).click();
    if (text) s.type(text);
    const before = s.reads.length;
    const submit = s.$(name === 'Skip' ? skip : send);
    assert.equal(submit.disabled, false);
    submit.click();
    await until(() => s.answers.length, 'notification.resolve');
    assert.ok(s.reads.length > before, 'submit rechecks the open question');
    expectResolve(s, expected);
    assert.equal(s.$('.question-plan-reader'), null);
    if (text && value) {
      await until(() => s.$('.next-question-sent-note'), 'qualified receipt');
      assert.equal(s.$('.next-question-sent-note').textContent, words);
    }
  });
}

for (const name of ['short', 'unicode', 'crlf']) {
  test(name + ' uses the revision of the original bytes', async t => {
    const q = record();
    q.envelope.card.plan = structuredClone(F.examples[name]);
    const s = setup(t, { q });
    await s.ready();
    s.$(choice('revise')).click();
    s.$(send).click();
    await until(() => s.answers.length, 'decision on ' + name);
    expectResolve(s, { selections: ['revise'] }, q);
  });
}

test('a plan-free decision retains its original payload and never requests plan status', async t => {
  const q = record();
  delete q.envelope.card.plan;
  const s = setup(t, { q });
  assert.equal(s.button(readLabel), undefined);
  s.$(choice('revise')).click();
  s.type(words);
  s.$(send).click();
  await until(() => s.answers.length, 'ordinary decision');
  assert.deepEqual(s.answers, [{ id: q.notification_id, kind: 'yes_no',
    payload: { selections: ['revise'], custom_text: words, submit: true } }]);
  assert.deepEqual(s.reads, []);
});

test('Bart, All pending and the thread share a draft, one qualified answer and one removal', async t => {
  const s = setup(t);
  await s.ready();
  s.$(choice('approve')).click();
  s.type(words);
  await s.openThreads();
  const pending = await until(() => s.$('.threads-list-heading button'), 'All pending');
  assert.match(pending.textContent, /All pending · 1/);
  pending.click();
  async function checkSurface(selector) {
    await until(() => s.$(selector + ' .next-question-form'), selector);
    const host = s.$(selector);
    await s.ready(host);
    const root = s.$('.next-question-form', host);
    assert.equal(root.dataset.questionId, original);
    assert.equal(s.$(choice('approve'), root).getAttribute('aria-checked'), 'true');
    assert.equal(s.$(own, root).value, words);
    assert.deepEqual(s.answers, []);
    return root;
  }
  await checkSurface('.threads-pending-answer');
  s.$('[aria-label="Open Trail maps in chat"]').click();
  await checkSurface('.chat-inline-questions');
  s.$('.chat-inline-questions .threads-review-link').click();
  const queue = await checkSurface('.threads-pending-answer');
  s.$(send, queue).click();
  await until(() => s.controller.getSnapshot().openCount === 0 && s.$('.threads-pending-list .threads-empty'),
    'the same decision clears in both the queue and the rail');
  assert.equal(s.$('.threads-pending-row'), null);
  assert.equal(s.$('.questions-face .next-question-form'), null);
  expectResolve(s, { selections: ['approve'], custom_text: words });
  assert.deepEqual({ type: 'notification.resolve', notification_id: s.answers[0].id, ...s.answers[0].payload },
    F.conditional.notification_resolve);
  // A lagging open list and thread show still name the old pair.
  s.$('[aria-label="Back to threads"]').click();
  const before = s.reads.length;
  (await until(() => s.$('.threads-row'), 'original thread')).click();
  await until(() => s.$('.threads-history') && s.reads.length > before, 'reopened thread verified the lagging question');
  await tick();
  assert.equal(s.$('.chat-inline-questions .next-question-form'), null);
  assert.equal(s.answers.length, 1);
});

test('loss of access at Send keeps the note and never calls resolve', async t => {
  const s = setup(t);
  await s.ready();
  s.$(choice('approve')).click();
  s.type(words);
  s.status = () => { throw new Error('Thread unavailable'); };
  s.$(send).click();
  const retry = await until(() => s.button(/^Try again$/), 'retry after refusal');
  assertGated(s);
  assert.equal(s.$(own).value, words);
  assert.deepEqual(s.answers, []);
  s.status = null;
  retry.click();
  await s.ready();
  assert.equal(s.$(own).value, words);
  assert.equal(s.$(choice('approve')).getAttribute('aria-checked'), 'true');
  assert.deepEqual(s.answers, [], 'retry of the read never submits the decision');
});

test('a stale commit gets explicit feedback, no receipt and no automatic retry', async t => {
  const s = setup(t, { resolve: () => ({ ok: false, type: 'notification.resolve.error',
    error_code: 'plan_stale', error: 'The plan changed. Review it again.' }) });
  await s.ready();
  s.$(choice('approve')).click();
  s.type(words);
  s.$(send).click();
  await until(() => /Not sent/.test(s.$('.nq-plan-problem')?.textContent), 'stale feedback');
  assert.doesNotMatch(s.$('.questions-face').textContent, /changed/, 'no words of the service');
  assert.equal(s.$(own).value, words);
  assert.equal(s.$('.next-question-sent'), null);
  assert.equal(s.controller.getSnapshot().openCount, 1);
  s.controller.update({ sessions: [] });
  await tick();
  expectResolve(s, { selections: ['approve'], custom_text: words });
});

test('a failed transport keeps the words and an explicit retry pins the same request', async t => {
  const s = setup(t, { resolve: () => { throw new Error('offline'); } });
  await s.ready();
  s.$(choice('revise')).click();
  s.type(words);
  s.$(send).click();
  await until(() => s.$('.next-question-not-sent') && s.$(send)?.disabled === false, 'open question after reconciliation');
  assert.equal(s.$(own).value, words);
  expectResolve(s, { selections: ['revise'], custom_text: words });
  s.resolve = null;
  s.$(send).click();
  await until(() => s.answers.length === 2 && s.$('.next-question-sent'), 'answer on explicit retry');
  assert.deepEqual(s.answers[1], s.answers[0]);
});

for (const sameBytes of [false, true]) {
  test('replacement during submit recheck drops the queued answer and starts clean' +
    (sameBytes ? ' even with identical plan bytes' : ''), async t => {
    const s = setup(t);
    await s.ready();
    s.$(choice('approve')).click();
    s.type(words);
    const delayed = deferred();
    let checking = false;
    s.status = async reply => {
      if (reply.question.question_id === original) {
        checking = true;
        await delayed.promise;
      }
      return reply;
    };
    const oldSubmit = s.$(send);
    oldSubmit.click();
    await until(() => checking || s.answers.length, 'submit started');
    assert.equal(s.answers.length, 0, 'nothing may leave before the new read');
    assert.equal(checking, true, 'must recheck status while the old question is still current');
    const next = record(F.replacement);
    if (sameBytes) next.envelope.card = structuredClone(F.fresh_status_card);
    next.envelope.title = 'Review the replacement?';
    await s.replace(next);
    delayed.resolve();
    await s.ready();
    oldSubmit.click();
    await tick();
    assert.equal(s.$('.nq-page').dataset.questionId, replacement);
    assert.equal(s.$(own).value, '', 'old words must never move');
    assert.equal(s.$('.next-question-option[aria-checked="true"]'), null, 'no old selection');
    assert.equal(s.$(send).disabled, true);
    assert.deepEqual(s.answers, [], 'neither the in-flight nor the detached button may submit');
    s.$(choice('revise')).click();
    s.$(send).click();
    await until(() => s.answers.length, 'fresh replacement decision');
    expectResolve(s, { selections: ['revise'] }, next);
  });
}

test('a late status for the old pair cannot unlock an unread replacement', async t => {
  const old = deferred(), fresh = deferred();
  const s = setup(t, { status: async reply => {
    await (reply.question.question_id === original ? old : fresh).promise;
    return reply;
  } });
  await until(() => s.reads.some(read => read.id === original), 'old read');
  await s.replace(record(F.replacement));
  await until(() => s.reads.some(read => read.id === replacement), 'replacement read');
  old.resolve();
  await tick();
  assertGated(s);
  fresh.resolve();
  await s.ready();
  assert.equal(s.$('.nq-page').dataset.questionId, replacement);
  assert.equal(s.$(own).value, '');
  assert.deepEqual(s.answers, []);
});

test('late plan_stale from an in-flight request cannot retry or write its draft on the replacement', async t => {
  const commit = deferred();
  const s = setup(t, { resolve: () => commit.promise });
  await s.ready();
  s.$(choice('approve')).click();
  s.type(words);
  s.$(send).click();
  await until(() => s.answers.length, 'old resolve reached the transport');
  expectResolve(s, { selections: ['approve'], custom_text: words });
  await s.replace(record(F.replacement));
  await s.ready();
  assert.equal(s.$(own).value, '');
  assert.equal(s.$('.next-question-option[aria-checked="true"]'), null);
  s.type('Check the new proof.');
  commit.resolve({ ok: false, type: 'notification.resolve.error', error_code: 'plan_stale',
    error: 'The old plan was replaced.' });
  await tick();
  s.controller.assetFrame({ type: '__reconnect' });
  s.controller.update({ notifications: [notice(s.q)] });
  await s.ready();
  assert.equal(s.$('.nq-page').dataset.questionId, replacement);
  assert.equal(s.$(own).value, 'Check the new proof.');
  assert.equal(s.$('.next-question-option[aria-checked="true"]'), null);
  assert.equal(s.$('.next-question-sent'), null);
  expectResolve(s, { selections: ['approve'], custom_text: words });
});

test('the original thread loses authority even if the pair and the revision still match', async t => {
  const s = setup(t);
  await s.ready();
  await s.openThreads();
  (await until(() => s.$('.threads-row'), 'thread list')).click();
  const chat = await until(() => s.$('.chat-inline-questions .next-question-form')?.closest('.chat-inline-questions'),
    'decision opened directly from the thread');
  await s.ready(chat);
  s.$(choice('approve'), chat).click();
  s.type(words, chat);
  const count = s.reads.length;
  s.status = reply => {
    reply.question.current_thread_id = 'thread-elsewhere';
    return reply;
  };
  s.$(send, chat).click();
  await until(() => s.reads.length > count && !s.$('.next-question-pending', chat), 'thread membership rechecked');
  await tick();
  assert.deepEqual(s.answers, []);
  assert.equal(s.controller.getSnapshot().openCount, 1);
  assert.equal(s.$(own, s.bart).value, words);
  assert.equal(s.$('.next-question-sent'), null);
});

const reader = '.question-plan-reader';
async function openReader(s, root = s.bart) {
  await s.ready(root);
  s.button(readLabel, root).click();
  return until(() => s.$(reader), 'plan reader');
}

test('an answer given under the open plan is pinned, closes the reader and shows its receipt on the card', async t => {
  const s = setup(t);
  const root = await openReader(s);
  assert.match(root.textContent, /South loop/);
  assert.equal(s.doc.querySelectorAll('.nq-plan-open').length, 1, 'the card inside the reader offers no second reader');
  s.$('[data-plan-action="answer"]', root).click();
  assert.equal(s.doc.activeElement, s.$(choice('approve'), root));
  s.$(choice('approve'), root).click();
  s.type(words, root);
  assert.equal(s.$(own).value, words, 'one draft');
  s.$(send, root).click();
  await until(() => s.$('.next-question-sent'), 'receipt');
  assert.equal(s.$(reader), null);
  assert.equal(s.doc.querySelector('[inert]'), null);
  assert.ok(s.bart.contains(s.$('.next-question-sent')));
  expectResolve(s, { selections: ['approve'], custom_text: words });
});

test('a plan that can no longer be read does not open from an earlier copy', async t => {
  const s = setup(t);
  await s.ready();
  s.status = () => { throw new Error('Thread unavailable'); };
  s.button(readLabel).click();
  await until(() => s.button(/^Try again$/), 'refusal');
  assertGated(s);
  assert.equal(s.$(reader), null);
  assert.doesNotMatch(s.doc.body.textContent, /South loop/);
});

test('a replaced question takes its open plan with it', async t => {
  const s = setup(t);
  await openReader(s);
  await s.replace(record(F.replacement));
  assert.equal(s.$(reader), null);
  assert.equal(s.doc.querySelector('[inert]'), null);
  await s.ready();
  assert.equal(s.$('.nq-page').dataset.questionId, replacement);
  assert.deepEqual(s.answers, []);
});

test('a renewed connection proves the plan again before any answer', async t => {
  const s = setup(t);
  await openReader(s);
  const gate = deferred();
  s.status = async reply => { await gate.promise; return reply; };
  const before = s.reads.length;
  s.controller.assetFrame({ type: '__reconnect' });
  assertGated(s);
  await until(() => s.reads.length > before, 'new read');
  assert.ok(s.$(reader), 'the place is kept while the new read runs');
  gate.resolve();
  await s.ready();
  assert.ok(s.$(reader));
  s.status = () => { throw new Error('Thread unavailable'); };
  s.controller.assetFrame({ type: '__reconnect' });
  await until(() => !s.$(reader), 'a refused plan closes');
  assertGated(s);
});

// Two decisions with plans, the first on screen and ready.
async function pair(t) {
  const s = setup(t);
  const other = record(F.replacement);
  Object.assign(other, { question_id: 'q-other', notification_id: 'n-other' });
  s.more = [other];
  s.addNotice(other);
  s.controller.showQuestion(original);
  await s.ready();
  return s;
}

test('a question that leaves its thread during the last read sends nothing', async t => {
  const s = setup(t);
  await s.ready();
  await s.openThreads();
  (await until(() => s.$('.threads-row'), 'thread list')).click();
  const chat = await until(() => s.$('.chat-inline-questions .next-question-form')?.closest('.chat-inline-questions'), 'thread');
  await s.ready(chat);
  s.$(choice('approve'), chat).click();
  let count = 0;
  s.status = reply => {
    // The thread's own check still finds it. The read of the plan right after does not.
    if (++count > 1) reply.question.current_thread_id = 'thread-elsewhere';
    return reply;
  };
  s.$(send, chat).click();
  await until(() => count > 1 && !s.$('.next-question-pending', chat), 'both reads');
  await tick();
  assert.deepEqual(s.answers, []);
  assert.equal(s.controller.getSnapshot().openCount, 1);
});

test('a renewed connection also ends the proof of a card that is not on screen', async t => {
  const s = await pair(t);
  const late = deferred();
  s.status = async reply => { await late.promise; return reply; };
  s.button(readLabel).click();
  s.controller.showQuestion('q-other');
  s.controller.assetFrame({ type: '__reconnect' });
  const gate = deferred();
  s.status = async reply => { await gate.promise; return reply; };
  late.resolve();
  await tick();
  const before = s.reads.filter(read => read.id === original).length;
  s.controller.showQuestion(original);
  assertGated(s);
  await until(() => s.reads.filter(read => read.id === original).length > before, 'a new read');
  gate.resolve();
  await s.ready();
});

test('a plan that arrives after its card was left does not open over another question', async t => {
  const s = await pair(t);
  const gate = deferred();
  s.status = async reply => { await gate.promise; return reply; };
  s.button(readLabel).click();
  s.controller.showQuestion('q-other');
  gate.resolve();
  await s.ready();
  assert.equal(s.$(reader), null);
  assert.equal(s.$('.nq-page').dataset.questionId, 'q-other');
});

for (const [name, leave] of [['Questions', s => s.controller.leaveCard()], ['a page that is only hidden', () => {}]]) {
  test('a plan that arrives after leaving ' + name + ' does not cover the other page of its seat', async t => {
    const s = setup(t);
    await s.ready();
    const gate = deferred();
    s.status = async reply => { await gate.promise; return reply; };
    s.button(readLabel).click();
    // The rail shows Atlas in the same seat. The Questions page keeps its form and is only hidden.
    leave(s);
    s.bart.hidden = true;
    s.$('.lanes-face').hidden = false;
    gate.resolve();
    await drawn();
    await s.ready();
    assert.equal(s.$(reader), null);
    assert.equal(s.doc.querySelector('[inert]'), null);
  });
}

test('an open plan leaves with its page of the shared seat', async t => {
  const s = setup(t);
  await openReader(s);
  s.controller.leavePlan(s.$('#threads'));
  assert.ok(s.$(reader), 'another frame leaves it alone');
  s.controller.leavePlan(s.$('.lanes-card'));
  assert.equal(s.$(reader), null);
  assert.equal(s.doc.querySelector('[inert]'), null);
});

test('coming back before a plan has arrived does not open it', async t => {
  const s = setup(t);
  await s.ready();
  const gate = deferred();
  s.status = async reply => { await gate.promise; return reply; };
  s.button(readLabel).click();
  s.controller.leaveCard();
  s.controller.openCard();
  gate.resolve();
  await drawn();
  await s.ready();
  assert.equal(s.$(reader), null);
});

test('the newest tap opens the plan, and Back reads again while an older read still hangs', async t => {
  const s = setup(t);
  await s.ready();
  const old = deferred();
  s.status = async reply => { await old.promise; return reply; };
  s.button(readLabel).click();
  await tick();
  s.status = null;
  s.button(readLabel).click();
  await until(() => s.$(reader), 'plan reader');
  s.status = () => { throw new Error('Thread unavailable'); };
  const before = s.reads.length;
  s.$('[data-plan-action="back"]').click();
  await until(() => s.reads.length > before, 'the read on the way back');
  await until(() => s.button(/^Try again$/), 'refusal');
  assertGated(s);
  old.resolve();
  await drawn();
  assertGated(s);
});

async function threadCard(s) {
  await s.openThreads();
  (await until(() => s.$('.threads-row'), 'thread list')).click();
  return until(() => s.$('.chat-inline-questions .next-question-form')?.closest('.chat-inline-questions'), 'thread');
}
const elsewhere = reply => { reply.question.current_thread_id = 'thread-elsewhere'; return reply; };
const gone = /Not available any more/;

test('a question that moved while its plan was open leaves nothing to answer in the old thread', async t => {
  const s = setup(t);
  const chat = await threadCard(s);
  await openReader(s, chat);
  s.status = elsewhere;
  s.controller.assetFrame({ type: '__reconnect' });
  await until(() => !s.$(reader), 'the plan closes');
  assertGated(s, chat);
  assert.match(chat.textContent, gone);
  await s.ready();
  assert.doesNotMatch(s.bart.textContent, gone);
});

for (const [when, reads] of [['by the check of the thread', 1], ['by the last read of the plan', 2]]) test('an answer stopped ' + when + ' because its question moved closes the plan and keeps the words', async t => {
  const s = setup(t);
  const chat = await threadCard(s);
  const root = await openReader(s, chat);
  s.type(words, root);
  let count = 0;
  s.status = reply => (++count > reads ? elsewhere(reply) : reply);
  s.$(send, root).click();
  await until(() => count > reads && !s.$(reader), 'the plan closes');
  for (const selector of [choice('approve'), own, send]) assert.notEqual(s.$(selector, chat)?.disabled, false, 'nothing to answer in the old thread');
  assert.deepEqual(s.answers, []);
  assert.equal(s.$(own, s.bart).value, words);
});

test('a card in the thread its question moved to reads the plan again', async t => {
  const s = setup(t, { status: elsewhere });
  await s.ready();
  s.status = null;
  const chat = await threadCard(s);
  await s.ready(chat);
  assert.doesNotMatch(chat.textContent, gone);
});

test('Back while an answer is on its way does not stop it', async t => {
  const s = setup(t);
  const root = await openReader(s);
  s.$(choice('approve'), root).click();
  const gate = deferred();
  s.status = async reply => { await gate.promise; return reply; };
  s.$(send, root).click();
  s.$('[data-plan-action="back"]').click();
  assert.equal(s.$(reader), null);
  gate.resolve();
  await until(() => s.answers.length, 'the answer');
  expectResolve(s, { selections: ['approve'] });
});

test('an answer stopped by a renewed connection says so and keeps its words', async t => {
  const s = setup(t);
  await s.ready();
  s.type(words);
  const gate = deferred();
  s.status = async reply => { await gate.promise; return reply; };
  s.$(send).click();
  await tick();
  s.controller.assetFrame({ type: '__reconnect' });
  gate.resolve();
  await until(() => /Not sent/.test(s.bart.textContent), 'the line that nothing was sent');
  await s.ready();
  assert.equal(s.$(own).value, words);
  assert.deepEqual(s.answers, []);
});

test('an open plan leaves with the place it was opened from', async t => {
  const wait = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (run, ms, ...rest) => wait(run, ms === 10_000 ? 20 : ms, ...rest));
  const s = setup(t);
  await openReader(s);
  s.unmount();
  await until(() => !s.$(reader), 'the plan closes');
  assert.equal(s.doc.querySelector('[inert]'), null);
});

test('a card with a plan is not offered to voice answers', () => {
  const { isVoiceEligible } = require('../renderer/voice_answers_binding');
  const page = { source: 'durable', key: 'k', notification: notice(record()) };
  assert.equal(isVoiceEligible(page), false);
  delete page.notification.question.card.plan;
  assert.equal(isVoiceEligible(page), true);
});

test('the pending list can be drawn again under an open plan', async t => {
  const s = setup(t);
  await s.openThreads();
  (await until(() => s.$('.threads-list-heading button'), 'All pending')).click();
  await until(() => s.$('.threads-pending-answer .next-question-form'), 'pending decision');
  const host = s.$('.threads-pending-answer');
  const root = await openReader(s, host);
  const other = record(F.replacement);
  Object.assign(other, { question_id: 'q-other', notification_id: 'n-other' });
  s.more = [other];
  s.addNotice(other);
  await until(() => s.$('.threads-pending-answer') !== host && s.$('.threads-pending-answer .next-question-form'), 'list drawn again');
  assert.equal(s.$(reader), root, 'the same reader stays');
  s.$(choice('revise'), root).click();
  s.$(send, root).click();
  await until(() => s.answers.length, 'answer from the reader');
  expectResolve(s, { selections: ['revise'] });
});

test('a plan this build cannot read leaves nothing to answer', async t => {
  const q = record();
  q.envelope.card.plan.format = 'next';
  const s = setup(t, { q });
  assert.match(s.$('.questions-face').textContent, /Update Pentacle to answer/);
  for (const selector of [send, skip, own, '.next-question-option']) assert.equal(s.$(selector, s.bart), null);
  assert.deepEqual(s.reads, []);
});

test('the card reader takes a plan only on a decision, with an exact revision and nothing else', () => {
  const { cardOf } = require('../renderer/next/question_card_model');
  const read = change => {
    const { card, response_mode, options } = structuredClone(F.first.envelope);
    change(card);
    return cardOf({ question: { card, response_mode, options } });
  };
  const { plan } = F.first.envelope.card;
  assert.deepEqual(read(() => {}).plan, plan);
  assert.deepEqual(read(card => { delete card.plan.markdown; }).plan, { revision: plan.revision });
  for (const [name, change] of Object.entries({
    'no plan object': card => { card.plan = plan.markdown; },
    'no revision': card => { delete card.plan.revision; },
    'upper case revision': card => { card.plan.revision = plan.revision.toUpperCase(); },
    'short revision': card => { card.plan.revision = plan.revision.slice(1); },
    'words that are no text': card => { card.plan.markdown = [plan.markdown]; },
    'a revision that is no text': card => { card.plan.revision = [plan.revision]; },
    'an unknown field': card => { card.plan.format = 'next'; },
    'an approval': card => { card.kind = 'approval'; },
  })) assert.equal(read(change), null, name);
});
