'use strict';

// Answering on the current Web: what each form offers, what it sends, and what survives.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createQuestions } = require('../renderer/next/questions');
const { createQuestionNotifications } = require('../renderer/next/question_notifications');

const flush = async (turns = 8) => { for (let i = 0; i < turns; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const OPTIONS = [{ label: 'Alpha', value: 'alpha', description: 'First option' }, { label: 'Beta', value: 'beta' }];

function notice(id, question = {}, extra = {}) {
  return { notification_id: `notice-${id}`, producer: 'agent_question.v1', state: 'open', title: `Question ${id}`, body: `Prompt ${id}`,
    actions: [{ kind: 'yes_no' }], ...extra,
    question: { question_id: id, state: 'open', producer_stream_id: 'fixture:chat', response_mode: 'single_choice', options: OPTIONS, ...question } };
}

function open(t, notifications, cc = {}, options = {}) {
  const dom = new JSDOM('<!doctype html><div id="list"></div><div id="spec"></div>');
  const { document, Event } = dom.window;
  const calls = [];
  const control = createQuestions({ document, notifications, ...options,
    cc: { notificationResolve: async (...args) => { calls.push(args); return { ok: true }; }, ...cc } });
  control.mountList(document.getElementById('list'));
  t.after(() => { control.dispose(); dom.window.close(); });
  const row = id => document.querySelector(`#list .next-question-list-item[data-question-id="${id}"]`);
  const type = (field, value) => { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); };
  return { control, document, calls, row, type };
}

test('a free-text question takes only typed words, sends them once as a resolved text, and an expired one is not offered', async t => {
  const s = open(t, [
    notice('typed', { response_mode: 'free_text', allow_custom: true, options: [] }),
    notice('gone', { response_mode: 'free_text', allow_custom: true, options: [], state: 'expired' }, { state: 'expired' }),
  ]);
  assert.equal(s.row('gone'), null);
  assert.equal(s.control.getSnapshot().openCount, 1);
  const card = s.row('typed');
  const field = card.querySelector('textarea');
  const send = card.querySelector('.next-question-send');
  assert.equal(field.getAttribute('aria-label'), 'Your own answer');
  assert.equal(card.querySelector('.next-question-option'), null);
  s.type(field, '  ');
  assert.equal(send.disabled, true);
  s.type(field, 'typed result');
  assert.equal(send.disabled, false);
  send.click(); send.click();
  await flush();
  assert.deepEqual(s.calls, [['notice-typed', 'resolved', { text: 'typed result', submit: true }]]);
});

test('an unreadable secret card never falls back to a text field', t => {
  const s = open(t, [notice('secret', { card: { subkind: 'secret' } })]);
  assert.equal(s.row('secret').querySelector('textarea'), null);
});

test('legacy choices allow words without Skip, and Send waits for a choice or typed words', async t => {
  const s = open(t, [notice('legacy'), notice('custom', { allow_custom: true })]);
  const legacy = s.row('legacy');
  const field = legacy.querySelector('textarea');
  const send = legacy.querySelector('.next-question-send');
  assert.equal(legacy.querySelector('.next-question-skip'), null);
  assert.equal(legacy.querySelector('.next-question-option-description').textContent, 'First option');
  assert.equal(send.disabled, true);
  s.type(field, 'another answer');
  assert.equal(send.disabled, false);
  s.type(field, '');
  assert.equal(send.disabled, true);
  legacy.querySelectorAll('.next-question-option')[1].click();
  assert.equal(send.disabled, false);
  send.click();

  const custom = s.row('custom');
  assert.ok(custom.querySelector('.next-question-skip'));
  s.type(custom.querySelector('textarea'), 'custom only');
  custom.querySelector('.next-question-send').click();
  await flush();
  assert.deepEqual(s.calls, [
    ['notice-legacy', 'yes_no', { selections: ['beta'], submit: true }],
    ['notice-custom', 'yes_no', { custom_text: 'custom only', submit: true }],
  ]);
});

test('after a lost reply whose status cannot be read, nothing is sent again until a status check succeeds', async t => {
  let sends = 0, offline = true;
  const s = open(t, [notice('unsure')], {
    notificationResolve: async () => { sends += 1; if (sends === 1) throw new Error('reply lost'); return { ok: true }; },
    promptList: async () => { if (offline) throw new Error('offline'); return { ok: true, questions: [{ question_id: 'unsure', state: 'open' }] }; },
  });
  s.row('unsure').querySelector('.next-question-option').click();
  s.row('unsure').querySelector('.next-question-send').click();
  await flush();
  const blocked = s.row('unsure');
  assert.equal(blocked.querySelector('.next-question-check').textContent, 'Check answer status');
  assert.equal(blocked.querySelector('.next-question-send').disabled, true);
  assert.equal(blocked.querySelector('.next-question-option').disabled, true);
  blocked.querySelector('.next-question-send').click();
  await flush();
  assert.equal(sends, 1);

  offline = false;
  blocked.querySelector('.next-question-check').click();
  await flush();
  const ready = s.row('unsure');
  assert.equal(ready.querySelector('.next-question-not-sent').textContent, 'Not sent');
  assert.equal(ready.querySelector('.next-question-option').getAttribute('aria-checked'), 'true');
  ready.querySelector('.next-question-send').click();
  await flush();
  assert.equal(sends, 2);
});

test('sending or skipping one question of a set resolves only that one and keeps what is drafted on a later one', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const inventory = { lanes: [{ lane_id: 'lane', title: 'Lane', members: [{ spec_id: 'spec', title: 'Spec' }], members_total: 1, goals: [] }] };
  const question = { spec_id: 'spec', allow_custom: true };
  const s = open(t, [notice('one', question), notice('two', question), notice('three', question)], {}, { inventory });
  s.control.mountCards(s.document.getElementById('spec'), { level: 'spec', specId: 'spec' });
  const spec = selector => s.document.querySelector(`#spec ${selector}`);
  const shown = () => spec('.next-question-card').dataset.questionId;
  const settle = async () => { await flush(); t.mock.timers.tick(3000); };
  spec('.next-question-next').click();
  spec('.next-question-next').click();
  spec('.next-question-option').click();
  s.type(spec('textarea'), 'pending note');
  spec('.next-question-prev').click();
  spec('.next-question-prev').click();
  assert.deepEqual(s.calls, [], 'picking, typing and paging send nothing');

  spec('.next-question-option').click();
  spec('.next-question-send').click();
  await settle();
  assert.deepEqual(s.calls, [['notice-one', 'yes_no', { selections: ['alpha'], submit: true }]]);
  assert.equal(shown(), 'two');

  spec('.next-question-skip').click();
  await settle();
  assert.deepEqual(s.calls.slice(1), [['notice-two', 'yes_no', { custom_text: 'Skipped by operator', submit: true }]]);
  assert.equal(s.control.getSnapshot().openCount, 1);
  assert.equal(shown(), 'three');
  assert.equal(spec('textarea').value, 'pending note');
  assert.equal(spec('.next-question-option').getAttribute('aria-checked'), 'true');
});

test('many new questions arriving during one identity read cause a single follow-up read', async () => {
  const requests = [];
  const index = createQuestionNotifications(() => {}, { promptList: () => new Promise(resolve => requests.push(resolve)) });
  const bare = i => ({ notification_id: `n${i}`, producer: 'agent_question.v1', state: 'open', question: { question_id: `q${i}`, state: 'open', producer_stream_id: 'fixture:chat' } });
  const listed = count => ({ ok: true, questions: Array.from({ length: count }, (_, i) => ({ question_id: `q${i}`, state: 'open', spec_id: 'spec' })) });
  index.ingest([bare(0)]);
  await flush();
  assert.equal(requests.length, 1);
  for (let i = 1; i < 10; i += 1) index.ingest([bare(i)]);
  await flush();
  assert.equal(requests.length, 1, 'no second read while one is in flight');
  requests[0](listed(1));
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(index.values().length, 10, 'a reply cannot retire what arrived after it was asked');
  requests[1](listed(10));
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(index.values().filter(item => item.question.spec_id === 'spec').length, 10);
});
