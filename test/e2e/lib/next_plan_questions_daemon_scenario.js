'use strict';

// W2 daemon. Use the gate's isolated operator profile, as in
// thread_promises_scenario. No status or resolution is synthesized here.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./next_lanes_harness');
const { fixtureRequest } = require('./closed_chat_scenario');
const { fixtures, wait, el, click, size, ready, formFor, draft, readAndReturn, reconnect, checkDraft } =
  require('./next_plan_questions_scenario');

async function observe(ctx) {
  await ctx.session.eval(`(() => {
    const cc = window.cc;
    const log = window.__plan = { reads: [], calls: [] };
    const status = cc.threadQuestion;
    cc.threadQuestion = async (...args) => {
      const reply = await status.apply(cc, args);
      await log.held;
      const q = reply?.question;
      log.reads.push({ id: q?.question_id, notice: q?.notification_id, revision: q?.envelope?.card?.plan?.revision,
        exact: reply?.type === 'prompt.status.ok' && !!args[2] && reply.request_id === args[2] && args[1] === q?.question_id });
      return reply;
    };
    const resolve = cc.notificationResolve;
    cc.notificationResolve = function(id, kind, payload) {
      log.calls.push(structuredClone({ id, kind, payload }));
      return resolve.call(cc, id, kind, payload);
    };
    return true;
  })()`);
}

// A plan that arrives after the rail has shown Atlas in the same seat stays away from it.
async function leaveBeforeItOpens(ctx, form) {
  const { session, report } = ctx;
  const page = name => el('.' + name + '-face');
  await session.eval('window.__plan.held = new Promise(resolve => { window.__plan.release = resolve; }); true');
  await click(ctx, form + ' .nq-plan-open');
  await click(ctx, '.rail-button[aria-label^="Atlas"]');
  await wait(ctx, `!${page('lanes')}.hidden && ${page('questions')}.hidden`, 'Atlas in the shared seat');
  const reads = await session.eval('window.__plan.reads.length');
  await session.eval('window.__plan.release(); delete window.__plan.held; delete window.__plan.release; true');
  await wait(ctx, 'window.__plan.reads.length > ' + reads, 'the held read');
  await session.eval('new Promise(resolve => setTimeout(() => resolve(true), 400))');
  report.ok('A plan that arrives late does not cover Atlas',
    await session.eval("!document.querySelector('.question-plan-reader') && !document.querySelector('.lanes-card [inert]')"));
}

async function answerOne(ctx, ownedIds, F, width) {
  const { session, report, runtime } = ctx;
  const { title, body, options } = F.first.envelope;
  const plan = width === 390 ? F.examples.crlf : F.examples.all;
  const answer = { value: width === 390 ? 'revise' : 'approve',
    words: F.conditional.notification_resolve.custom_text, marker: 'South loop' };
  await size(ctx, width);
  await session.eval('window.__plan.calls.length = 0; window.__plan.reads.length = 0; true');
  const q = await H.seedQuestion(ctx, ownedIds, { key: 'plan-' + width,
    title, body, options, card: { v: 1, kind: 'decision', plan } });
  assert.ok(q.notification_id);
  assert.equal(q.envelope.card.plan?.revision, plan.revision);
  assert.ok(q.envelope.card.plan?.markdown === plan.markdown, 'original Markdown bytes on the open status');
  const id = q.question_id;
  const notice = await H.notificationFor(ctx, id);
  assert.equal(notice?.notification_id, q.notification_id);
  assert.deepEqual(notice?.question?.card?.plan, { revision: plan.revision }, 'notification.list is reduced');
  const listed = await session.eval(`window.cc.promptList({ open: true }).then(reply =>
    reply.questions.find(q => q.question_id === ${JSON.stringify(id)}))`);
  assert.equal(listed?.notification_id, q.notification_id);
  assert.deepEqual(listed?.envelope?.card?.plan, { revision: plan.revision }, 'prompt.list is reduced');
  await H.waitForQuestion(ctx, id);
  await H.openQuestion(ctx, id);
  const form = formFor('Bart', id);
  await ready(ctx, form, title);
  await draft(ctx, form, answer.value, answer.words);
  if (width === 1440) {
    await leaveBeforeItOpens(ctx, form);
    await H.openQuestion(ctx, id);
    await checkDraft(ctx, form, answer.value, answer.words);
  }
  await readAndReturn(ctx, 'Bart', q, answer);
  const before = await session.eval('window.__plan.reads.length');
  await reconnect(ctx);
  await H.openQuestion(ctx, id);
  await ready(ctx, form, title);
  await checkDraft(ctx, form, answer.value, answer.words);
  await wait(ctx, 'window.__plan.reads.length > ' + before, 'fresh authenticated plan read after reconnect');
  const checked = await session.eval('window.__plan.reads.length');
  await click(ctx, form + ' .next-question-send');
  await wait(ctx, `window.__plan.calls.length > 0 && ${el('.rail-button[aria-label^="Questions"]')}.dataset.count === '0'`,
    'one resolution accepted by the isolated daemon');
  const log = await session.eval('window.__plan');
  assert.ok(log.reads.length > checked, 'submit verifies status again');
  assert.ok(log.reads.every(read => read.exact && read.id === id && read.notice === q.notification_id &&
    read.revision === plan.revision), 'each status is for the pinned question, notification and revision');
  assert.deepEqual(log.calls, [{ id: q.notification_id, kind: 'yes_no', payload: {
    selections: [answer.value], custom_text: answer.words, submit: true, plan_revision: plan.revision } }]);
  const status = await fixtureRequest(runtime, H.PRODUCER, { type: 'prompt.status', question_id: id });
  assert.equal(status.type, 'prompt.status.ok');
  const stored = status.question;
  assert.equal(stored.question_id, id);
  assert.equal(stored.notification_id, q.notification_id);
  assert.ok(['answered', 'consumed'].includes(stored.state));
  assert.deepEqual(stored.answer?.selections, [answer.value]);
  assert.equal(stored.answer.custom_text, answer.words);
  assert.equal(stored.answer.plan_revision, plan.revision, 'revision recorded by the daemon');
  assert.equal(stored.envelope?.card?.plan?.markdown, undefined, 'closed status is reduced');
  await reconnect(ctx);
  await wait(ctx, `!${el('.questions-face [data-question-id="' + id + '"]')}`, 'no stale card after receipt and reconnect');
  assert.deepEqual(await session.eval('window.__plan.calls'), log.calls, 'one resolve even through reconnect');
  report.ok(width + 'px stored question, notification, qualified choice and revision match the reader',
    stored.answer.plan_revision === plan.revision && stored.answer.custom_text === answer.words,
    { questionId: id, notificationId: stored.notification_id, revision: stored.answer.plan_revision, state: stored.state });
}

async function ordinaryControl(ctx, ownedIds, F) {
  const { title, body, options } = F.first.envelope;
  const q = await H.seedQuestion(ctx, ownedIds, { key: 'ordinary-decision', title, body, options,
    card: { v: 1, kind: 'decision' } });
  const form = formFor('Bart', q.question_id);
  const before = await ctx.session.eval('window.__plan.calls.length');
  await H.waitForQuestion(ctx, q.question_id);
  await H.openQuestion(ctx, q.question_id);
  await wait(ctx, `${el(form)}?.dataset.kind === 'decision'`, 'ordinary decision');
  assert.doesNotMatch(await ctx.session.eval(el(form) + '.textContent'), /Read full plan/i);
  await click(ctx, form + ' [data-option-value="revise"]');
  await click(ctx, form + ' .next-question-send');
  await wait(ctx, `window.__plan.calls.length > ${before} && ${el('.rail-button[aria-label^="Questions"]')}.dataset.count === '0'`,
    'ordinary answer accepted');
  assert.deepEqual(await ctx.session.eval('window.__plan.calls.slice(' + before + ')'), [
    { id: q.notification_id, kind: 'yes_no', payload: { selections: ['revise'], submit: true } },
  ]);
  const stored = await fixtureRequest(ctx.runtime, H.PRODUCER, { type: 'prompt.status', question_id: q.question_id });
  assert.deepEqual(stored.question?.answer?.selections, ['revise']);
  assert.equal(Object.hasOwn(stored.question.answer, 'plan_revision'), false);
}

async function planQuestionsDaemon(ctx, ownedIds, hooks) {
  const F = fixtures();
  const { runtime, configureModeler } = ctx;
  if (!ctx.fixture || !runtime.fixtureScratch || !runtime.fixtureDaemonPort || !configureModeler ||
      !runtime.modelerFixture?.origin) throw Error('Isolated Web gate and operator fixture required');
  const scope = path.join(runtime.fixtureScratch, 'thread-storage-scope.v1.json');
  fs.writeFileSync(scope, JSON.stringify({ version: 1, operator_login: 'tester@example.test',
    namespace: randomBytes(32).toString('hex') }), { flag: 'wx', mode: 0o600 });
  try {
    await configureModeler(true, '/');
    hooks.push(await H.enterNext({ ...ctx, url: runtime.modelerFixture.origin }, 1440));
    await observe(ctx);
    for (const width of [1440, 390]) await answerOne(ctx, ownedIds, F, width);
    await ordinaryControl(ctx, ownedIds, F);
  } finally {
    try { fs.unlinkSync(scope); } finally { await configureModeler(null); }
    if (hooks.length) await wait(ctx, `location.origin === ${JSON.stringify(new URL(ctx.url).origin)}
      && document.readyState === 'complete' && !!window.__nextLanesGetEvidence`, 'restored gate profile before cleanup');
  }
}

module.exports = { planQuestionsDaemon };
