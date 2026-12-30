'use strict';

// W2. Run the real renderer through the same gate and subscription as the
// other Questions scenarios. Only the fixture journey substitutes RPC data.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./next_lanes_harness');
const { row } = require('../../fixtures/thread_review.cjs');
const wire = require('../../../pentacle-chat-core/tests/fixtures/thread-wire-v1.json');

const json = JSON.stringify;
const hash = value => createHash('sha256').update(value).digest('hex');
function fixtures() {
  const bytes = fs.readFileSync(path.join(__dirname, '../../fixtures/plan_fixtures_v1.json'));
  assert.equal(hash(bytes), '78f4f333c7bf03cb7dc2e8f6d52f8f40d22614f299e4d49164ef2ea8b7a4407d');
  return JSON.parse(bytes.toString('utf8'));
}

const reader = '.question-plan-reader';
const scroll = reader + ' .question-plan-reader-scroll';
const rail = '.rail-button[aria-label^="Questions"]';
const threads = '.rail-button[aria-label="Threads"]';
const pending = '.popover .threads-list-heading button';
const threadRow = '.popover .threads-row[data-thread-id="' + wire.show.thread_id + '"]';
const roots = {
  Bart: '.lanes-card:not([hidden]) .questions-face:not([hidden])',
  thread: '.thread-card:not([hidden]) .chat-inline-questions',
  queue: '.thread-card:not([hidden]) .threads-pending-answer',
};
const formFor = (place, id) => roots[place] + ' .next-question-form[data-question-id="' + id + '"]';
const el = selector => 'document.querySelector(' + json(selector) + ')';
const wait = (ctx, expression, label) => ctx.session.waitFor(expression, { label, timeoutMs: ctx.timeoutMs, intervalMs: 50 });
const visible = selector => '!!' + el(selector) + '?.getClientRects().length';
const paints = ctx => ctx.session.eval('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
async function click(ctx, selector) {
  await wait(ctx, visible(selector) + ' && !' + el(selector) + '.disabled', 'visible, enabled ' + selector);
  assert.equal(await ctx.session.click(selector), true, selector);
}
async function size(ctx, width) {
  await ctx.session.send('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 956 : 900,
    deviceScaleFactor: 1, mobile: false });
  await wait(ctx, 'innerWidth === ' + width, 'viewport ' + width);
  await paints(ctx);
}

async function reconnect(ctx) {
  const { session } = ctx;
  const before = await session.eval(`(() => {
    const socket = window.__nextLanesSocket;
    if (socket?.readyState !== 1) throw Error('Expected open gate socket');
    const info = { sequence: window.__nextLanesSocketSequence,
      reads: window.__nextLanesSourceEvents.filter(event => event.source === 'getChatStreamState').length };
    socket.close();
    return info;
  })()`);
  await wait(ctx, `window.__nextLanesSocketSequence > ${before.sequence}
    && window.__nextLanesSocket?.readyState === 1 && window.cc.webConnectionState().open
    && window.__nextLanesSourceEvents.filter(event => event.source === 'getChatStreamState').length > ${before.reads}`,
  'new /cc connection and renderer snapshot');
  await paints(ctx);
}

function planButton(form) {
  return `[...${el(form)}.querySelectorAll('button')].find(button => /Read full plan/i.test(button.textContent))`;
}

async function ready(ctx, form, title) {
  await wait(ctx, visible(form), 'existing question form in ' + form);
  assert.ok(await ctx.session.eval(`!!${planButton(form)}`), 'Read full plan is missing in ' + form);
  await wait(ctx, `${el(form + ' .next-question-option')}?.disabled === false
    && ${el(form + ' .next-question-own')}?.disabled === false && !${planButton(form)}.disabled`,
  'authorized plan on ' + form);
  assert.equal(await ctx.session.eval(el(form + ' .nq-title') + '.textContent'), title);
}

async function checkDraft(ctx, form, value, words) {
  await wait(ctx, visible(form), 'the originating decision is visible');
  const state = await ctx.session.eval(`(() => {
    const form = ${el(form)};
    return { text: form.querySelector('.next-question-own').value,
      choices: [...form.querySelectorAll('.next-question-option[aria-checked="true"]')].map(b => b.dataset.optionValue),
      calls: window.__plan.calls.length };
  })()`);
  assert.deepEqual(state, { text: words, choices: [value], calls: 0 }, 'draft and unsubmitted choice in ' + form);
}

async function draft(ctx, form, value, words) {
  await click(ctx, form + ' [data-option-value="' + value + '"]');
  assert.equal(await ctx.session.type(form + ' .next-question-own', words), true);
  await checkDraft(ctx, form, value, words);
}

async function openPlan(ctx, form) {
  const { session } = ctx;
  const start = await session.eval('window.__plan.reads.length');
  assert.ok(await session.eval(`(() => {
    const button = ${planButton(form)};
    if (!button?.getClientRects().length || button.disabled) return false;
    button.scrollIntoView({ block: 'center' }); button.click(); return true;
  })()`), 'can open the visible plan');
  await wait(ctx, visible(scroll), 'full-frame reader');
  await paints(ctx);
  assert.ok(await session.eval(`window.__plan.reads.length > ${start} && document.querySelectorAll('${reader}').length === 1`),
    'open rechecks access and opens one reader');
}

// The helper checks document content, scrolling, overflow and clicks only.
// Exercise origin, restored position, focus and submission independently.
async function readAndReturn(ctx, place, q, { marker, long = false, wideTable = false, value, words, earlier = false }) {
  const { session } = ctx;
  const form = formFor(place, q.question_id);
  const title = q.envelope.title;
  await ready(ctx, form, title);
  await checkDraft(ctx, form, value, words);
  if (earlier) {
    await click(ctx, '.thread-card .threads-older');
    await wait(ctx, '!!window.__plan.resumeEarlier', 'an older timeline read is in flight');
  }
  await openPlan(ctx, form);
  const { assertPlanReader } = require('./plan_reader_assertions');
  if (long) await assertPlanReader(ctx, { title, marker, long, wideTable, action: 'none' });
  if (wideTable) {
    assert.ok(await session.eval(`parseFloat(getComputedStyle(${el(scroll + ' td')}).fontSize) >= 22`),
      'large text actually applied to the narrow table');
  }
  const top = await session.eval(`(() => {
    const view = ${el(scroll)};
    view.scrollTop = Math.floor((view.scrollHeight - view.clientHeight) * .43);
    return view.scrollTop;
  })()`);
  if (long) assert.ok(top > 50, 'long content has a real reading position');
  await paints(ctx);
  if (earlier) {
    await session.eval('window.__plan.resumeEarlier(); true');
    await wait(ctx, `${el('.thread-card .threads-history')}?.textContent.includes('Earlier map note')`,
      'earlier page appended to the original thread');
    await paints(ctx);
    assert.ok(await session.eval(`Math.abs(${el(scroll)}.scrollTop - ${top}) <= 2`),
      'loading earlier messages does not move the plan');
  }
  const reads = await session.eval('window.__plan.reads.length');
  if (long) await click(ctx, reader + ' [data-plan-action="back"]');
  else await assertPlanReader(ctx, { title, marker, action: 'back' });
  await wait(ctx, '!' + el(reader), 'Back closes the reader');
  await ready(ctx, form, title);
  // The card stays usable meanwhile: the plan was proved, and sending checks it once more.
  await wait(ctx, 'window.__plan.reads.length > ' + reads, 'Back rechecks the question');
  await checkDraft(ctx, form, value, words);
  await openPlan(ctx, form);
  if (long) await wait(ctx, `Math.abs(${el(scroll)}.scrollTop - ${top}) <= 2`, 'restored plan offset in ' + place);
  await assertPlanReader(ctx, { title, marker, long, wideTable, action: 'answer' });
  await wait(ctx, `(() => {
    const target = document.activeElement;
    const owner = target?.closest('.next-question-form');
    if (!target?.matches('.next-question-option') || owner?.dataset.questionId !== ${json(q.question_id)}) return false;
    if (!(${el(reader)} || ${el(form)})?.contains(target)) return false;
    const box = target.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight;
  })()`, 'Answer focuses a visible choice in the same question');
  assert.equal(await session.eval('window.__plan.calls.length'), 0, 'Answer is navigation only');
  if (await session.eval('!!' + el(reader))) {
    await click(ctx, reader + ' [data-plan-action="back"]');
    await wait(ctx, '!' + el(reader), 'return from the choices');
  }
  await ready(ctx, form, title);
  await checkDraft(ctx, form, value, words);
  ctx.report.ok('reader and draft return to ' + place + ' at ' + await session.eval('innerWidth') + 'px',
    await session.eval(visible(form) + ' && window.__plan.calls.length === 0 && !' + el(reader)),
    { questionId: q.question_id, top, earlier, wideTable });
}

// Browser fixture: the entry's live question store, thread panel, decision
// controller, transcript, reader and reconnect handlers all stay in place.
function installFixture({ question, thread, list, show, timeline }) {
  const cc = window.cc;
  const state = window.__plan = { calls: [], reads: [], closed: false, bad: false, resumeEarlier: null };
  const namespace = 'c'.repeat(64);
  const q = structuredClone(question);
  const plan = q.envelope.card.plan;
  q.envelope.card.plan = { revision: plan.revision };
  const notice = { notification_id: q.notification_id, state: 'open', producer: 'agent_question.v1',
    title: q.envelope.title, body: q.envelope.body, actions: [{ kind: 'yes_no' }],
    answer_to_stream_id: q.producer_stream_id, question: { ...q.envelope, question_id: q.question_id,
      producer_stream_id: q.producer_stream_id, state: 'open', snoozed_until: null, spec_id: null } };
  const threadRow = () => ({ ...structuredClone(thread), waiting: !state.closed,
    rolling: { question_ids: state.closed ? [] : [q.question_id] } });
  const author = timeline.entries[0];
  const entry = (n, text) => ({ ...author, subject_id: 'map-' + n, text, full_text: true,
    happened_at: new Date(Date.UTC(2026, 11, 21, 0, 0, n)).toISOString() });
  const notices = () => state.closed ? [] : [structuredClone(notice)];
  const snapshot = cc.getChatStreamState;
  cc.getChatStreamState = async (...args) => ({ ...await snapshot.apply(cc, args), notifications: notices() });
  cc.threadScopeGet = async () => ({ namespace, connectionGeneration: String(cc.webConnectionState().epoch) });
  cc.threadList = async () => ({ ...list, view: 'open_attention', threads: [threadRow()] });
  cc.threadSummary = async (_ns, thread_id, request_id) => {
    const saved_at = '2026-12-21T00:00:30Z';
    const objective = { sequence: 1, kind: 'objective', saved_at, text: 'Confirm the print run',
      source: { happened_at: saved_at, subject_id: 'map-30', subject_kind: 'publication',
        subject_stream: author.subject_stream } };
    return { type: 'thread_ledger.thread.status.ok', thread_id, request_id,
      current: { objective, checks: [], decisions: [], progress: null },
      freshness: { objective_present: true, last_visible_save_at: saved_at, progress_at: null, operator_messages_since_save: 0 },
      events: [objective], next_before: null };
  };
  cc.threadShow = async (_ns, id) => {
    if (id !== thread.thread_id) throw Error('Unexpected thread');
    const current = threadRow();
    return { ...show, ...current, lead: null, lead_qualifies: false, append_protocol: undefined, append_target: null,
      waiting_for_operator: current.rolling.question_ids.slice() };
  };
  cc.threadTimeline = async (_ns, id, after) => {
    if (id !== thread.thread_id) throw Error('Unexpected timeline');
    if (after) {
      if (after[1] !== 'map-1') return { ...timeline, entries: [], next_key: null };
      await new Promise(resolve => { state.resumeEarlier = resolve; });
      state.resumeEarlier = null;
    }
    const entries = after ? [entry(0, 'Earlier map note')] :
      Array.from({ length: 30 }, (_, i) => entry(30 - i, 'Trail history ' + (30 - i)));
    const last = entries.at(-1);
    return { ...timeline, entries, next_key: [last.happened_at, last.subject_id, last.subject_kind, last.subject_stream] };
  };
  cc.promptList = async () => ({ ok: true, type: 'prompt.list.ok', questions: state.closed ? [] : [structuredClone(q)] });
  cc.notificationList = async () => ({ ok: true, notifications: notices() });
  cc.threadQuestion = async (ns, id, request_id) => {
    if (ns !== namespace || id !== q.question_id || !request_id || state.closed) throw Error('Unknown question');
    state.reads.push({ id, request_id });
    const found = structuredClone(question);
    if (state.bad) found.notification_id = 'n-mismatched';
    return { ok: true, type: 'prompt.status.ok', request_id, question: found };
  };
  cc.notificationResolve = async (id, kind, payload) => {
    state.calls.push(structuredClone({ id, kind, payload }));
    if (state.closed || id !== q.notification_id || payload?.plan_revision !== plan.revision)
      return { ok: false, error_code: 'plan_stale', error: 'The plan changed.' };
    state.closed = true;
    return { ok: true };
  };
  window.__nextLanesEmitSourceFrame({ type: 'notification', notification: structuredClone(notice) });
  return true;
}

async function refuseOpen(ctx, form, answer) {
  const { session } = ctx;
  await session.eval(`window.__plan.bad = true; ${planButton(form)}.click(); true`);
  const retry = `${el(form)}.querySelector('button.next-question-retry:enabled')`;
  await wait(ctx, `${retry}?.textContent === 'Try again'`, 'Retry after the plan read returns another notification');
  assert.equal(await session.eval(`!!${el(reader)}`), false, 'a mismatched read cannot show an earlier copy');
  assert.ok(await session.eval(`(() => {
    const controls = ${el(form)}.querySelectorAll('.next-question-option,.next-question-own,.next-question-send,.next-question-skip');
    return controls.length === 5 && [...controls].every(control => control.disabled);
  })()`));
  await checkDraft(ctx, form, answer.value, answer.words);
  await session.eval(`window.__plan.bad = false; ${retry}.click(); true`);
  await ready(ctx, form, answer.title);
  await checkDraft(ctx, form, answer.value, answer.words);
}

async function verifyCleared(ctx, q, answer) {
  const { session } = ctx;
  const calls = () => session.eval('window.__plan.calls');
  const expected = [{ id: q.notification_id, kind: 'yes_no', payload: { selections: [answer.value],
    custom_text: answer.words, submit: true, plan_revision: q.envelope.card.plan.revision } }];
  await wait(ctx, `window.__plan.calls.length > 0 && ${el(rail)}.dataset.count === '0'`, 'one answer clears the rail');
  assert.deepEqual(await calls(), expected);
  await H.openQuestionList(ctx);
  await wait(ctx, visible(roots.Bart + ' .next-question-empty'), 'Questions shows its empty state');
  assert.equal(await session.eval(`!!${el(roots.Bart + ' [data-question-id="' + q.question_id + '"]')}`), false);
  await click(ctx, threads);
  await wait(ctx, `${el(pending)}?.textContent.includes('All pending · 0')`, 'no pending count');
  await click(ctx, pending);
  await wait(ctx, visible('.threads-pending-list .threads-empty'), 'no queue answer remains');
  await click(ctx, '[aria-label="Back to threads"]');
  await click(ctx, threadRow);
  await wait(ctx, `${el('.thread-card .threads-history')}?.textContent.includes('Trail history 30')`,
    'reopened thread has loaded its transcript');
  assert.equal(await session.eval(`!!${el('.thread-card .next-question-form')}`), false, 'no inline answer remains');
  await reconnect(ctx);
  await wait(ctx, `${el(rail)}.dataset.count === '0' && !${el('.next-question-form[data-question-id="' + q.question_id + '"]')}`,
    'an answered plan stays gone on reconnect');
  assert.deepEqual(await calls(), expected, 'no reconnect resubmission');
}

async function planQuestions(ctx, _ownedIds, hooks) {
  if (!ctx.fixture || !ctx.runtime.fixtureScratch) throw Error('Isolated Web gate required');
  const F = fixtures();
  const { session, report } = ctx;
  for (const width of [1440, 390]) {
    if (hooks.length) {
      await H.cleanupHook(ctx, hooks.at(-1));
      hooks.pop();
    }
    hooks.push(await H.enterNext(ctx, width));
    const q = { ...structuredClone(F.first), producer_stream_id: H.PRODUCER, current_thread_id: wire.show.thread_id,
      origin_thread_id: wire.show.thread_id, answer: null, snoozed_until: null };
    // The narrow case adds the wide table to the rich text fixture and
    // repeats the complete section so both scroll directions are exercised.
    const markdown = F.examples.all.markdown.split('| Area |')[0] + F.examples.wide.markdown + '\n' +
      ('## Survey\n\nRead **all** rows before sending.\n\n- North\n- South\n\n').repeat(70) + '**End** 🗺️\n';
    q.envelope.card.plan = width < 600 ? { markdown, revision: hash(markdown) } : F.examples.maximum;
    const data = { question: q, thread: row(wire.show.thread_id, { question_ids: [q.question_id] }, 'Trail maps'),
      list: wire.list, show: wire.show, timeline: wire.timeline };
    await session.eval('(' + installFixture.toString() + ')(' + json(data) + ')');
    if (width < 600) {
      // Emulate a large-text user stylesheet; leave layout and overflow to the reader.
      await session.eval(`(() => {
        const style = document.createElement('style');
        style.textContent = '${scroll} :is(p, li, th, td) { font-size: 22px !important }';
        document.head.appendChild(style);
        return true;
      })()`);
    }
    await wait(ctx, `${el(rail)}?.dataset.count === '1'`, 'one synthetic decision');
    const answer = { title: q.envelope.title, marker: 'South loop', long: true, wideTable: width < 600,
      value: width < 600 ? 'revise' : 'approve', words: F.conditional.notification_resolve.custom_text };
    const bart = formFor('Bart', q.question_id);
    await H.openQuestion(ctx, q.question_id);
    await ready(ctx, bart, answer.title);
    assert.equal(await session.eval(`${el(bart)}.textContent.includes('South loop')`), false, 'no inline plan dump');
    await draft(ctx, bart, answer.value, answer.words);
    await readAndReturn(ctx, 'Bart', q, answer);
    if (width < 600) await refuseOpen(ctx, bart, answer);
    const count = await session.eval('window.__plan.reads.length');
    await reconnect(ctx);
    await H.openQuestion(ctx, q.question_id);
    await ready(ctx, bart, answer.title);
    await checkDraft(ctx, bart, answer.value, answer.words);
    assert.ok(await session.eval(`window.__plan.reads.length > ${count}`), 'reconnect revalidates the plan');

    await click(ctx, threads);
    await wait(ctx, `${el(pending)}?.textContent.includes('All pending · 1')`, 'one pending decision');
    await click(ctx, pending);
    await readAndReturn(ctx, 'queue', q, answer);
    await click(ctx, '[aria-label="Open Trail maps in chat"]');
    await readAndReturn(ctx, 'thread', q, { ...answer, earlier: true });
    const chip = '.thread-card .thread-status-chip';
    const recap = '.thread-card .thread-status-panel:not([hidden]) .thread-status-content';
    await click(ctx, chip);
    await wait(ctx, `${el(recap)}?.textContent.includes('Confirm the print run')`, 'the actual thread recap is open');
    assert.doesNotMatch(await session.eval(el(recap) + '.textContent'), /Read full plan|South loop|Check labels/);
    assert.equal(await session.eval(`!!${el(recap + ' .next-question-form')}`), false, 'recap has no answer form');
    await click(ctx, chip);
    await wait(ctx, '!' + el(recap), 'return from recap');
    await checkDraft(ctx, formFor('thread', q.question_id), answer.value, answer.words);
    let place = 'thread';
    if (width < 600) {
      await click(ctx, '.chat-inline-questions .threads-review-link');
      place = 'queue';
    }
    const form = formFor(place, q.question_id);
    await ready(ctx, form, answer.title);
    await checkDraft(ctx, form, answer.value, answer.words);
    const prior = await session.eval('window.__plan.reads.length');
    await reconnect(ctx);
    if (place === 'queue') {
      // The queue has no selected thread for the shell to restore.
      await click(ctx, threads);
      await wait(ctx, `${el(pending)}?.textContent.includes('All pending · 1')`, 'same pending decision after reconnect');
      await click(ctx, pending);
    }
    await ready(ctx, form, answer.title);
    await checkDraft(ctx, form, answer.value, answer.words);
    assert.ok(await session.eval('window.__plan.reads.length > ' + prior), place + ' rechecks the plan on reconnect');
    await click(ctx, form + ' .next-question-send');
    await verifyCleared(ctx, q, answer);
    report.ok(width + 'px one ' + place + ' answer clears Bart, thread and All pending and survives reconnect',
      await session.eval(`window.__plan.calls.length === 1 && ${el(rail)}.dataset.count === '0'`),
      { questionId: q.question_id, revision: q.envelope.card.plan.revision, choice: answer.value });
  }
}

module.exports = { planQuestions, fixtures, wait, el, click, size, ready, formFor, draft, readAndReturn, reconnect, checkDraft };
