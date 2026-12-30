'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createQuestionNotifications } = require('../renderer/next/question_notifications');

test('snapshot and live updates merge, and late hydration cannot resurrect an answer', () => {
  let changes = 0;
  const index = createQuestionNotifications(() => changes++);
  const question = { notification_id: 'n1', producer: 'agent_question.v1', state: 'open', question: { question_id: 'q1', producer_stream_id: 'host:child', state: 'open' } };
  index.frame({ type: 'snapshot', notifications: [question] });
  index.frame({ type: 'notification', notification: { notification_id: 'n1', state: 'answered', question: { state: 'answered' } } });
  index.ingest([question]);
  assert.equal(index.values().length, 1);
  assert.equal(index.values()[0].state, 'answered');
  assert.equal(index.values()[0].question.question_id, 'q1');
  assert.equal(changes, 2);
});

test('ignores unrelated notifications and malformed frames', () => {
  const index = createQuestionNotifications();
  index.frame({ type: 'notification', notification: { id: 'other', producer: 'other' } });
  index.frame(null);
  assert.deepEqual(index.values(), []);
});

function openView() {
  return { notification_id: 'notice', producer: 'agent_question.v1', state: 'open', question: {
    question_id: 'request', producer_stream_id: 'host:seat', state: 'open', card: { v: 1, kind: 'input', subkind: 'secret_view', secret_view: {
      store: 'ssm', name: '/example/name', asker_stream_id: 'host:seat', asker_generation: 'generation',
      asker_display_name: 'Agent', created_at: 1000, expires_at: 1600,
    } },
  } };
}

test('view receipts are retained only for cards seen open in this window', () => {
  const index = createQuestionNotifications();
  const open = openView();
  const closed = { ...open, state: 'answered', question: { ...open.question, state: 'answered', answer: { text: 'Shown' } } };
  index.ingest([closed]);
  assert.deepEqual(index.secretViewValues(), []);
  const current = createQuestionNotifications();
  current.ingest([open]);
  current.ingest([closed]);
  assert.equal(current.secretViewValues()[0].question.answer.text, 'Shown');
  current.ingest([open]);
  assert.equal(current.secretViewValues()[0].question.state, 'answered');
});

test('a view receipt cannot replace the request identity or public source', () => {
  const index = createQuestionNotifications();
  const open = openView();
  index.ingest([open]);
  index.ingest([{ ...open, state: 'answered', question: { ...open.question, state: 'answered',
    card: { ...open.question.card, secret_view: { ...open.question.card.secret_view, name: '/example/other' } }, answer: { text: 'Shown' } } }]);
  assert.equal(index.secretViewValues()[0].question.state, 'open');
  assert.equal(index.secretViewValues()[0].question.card.secret_view.name, '/example/name');
});

// A stored secret card that no longer validates: the daemon serves its notification without the question and
// leaves it out of prompt.list(open), so the merge has nothing to rebuild a plain question from. Before, the
// open list carried its envelope and the merge rebuilt a plain question with a text box and Later.
test('a withheld secret question is rebuilt by neither the snapshot nor the open list', async () => {
  const withheld = { notification_id: 'n-secret', producer: 'agent_question.v1', state: 'open', title: 'T', body: 'B',
    actions: [{ action_id: 'a0', kind: 'yes_no', label: 'I don’t have it' }] };
  const envelope = { title: 'T', body: 'B', response_mode: 'single_choice', options: [{ label: 'I don’t have it', value: 'none' }],
    card: { v: 1, kind: 'input', subkind: 'secret', secret: { name: 'a/b', used_by: 'x', fields: [{ id: 'constructor', label: 'L', secret: true }] } } };
  const listed = { question_id: 'q-secret', notification_id: 'n-secret', producer_stream_id: 'host-a:seat-1', state: 'open', envelope };
  const opened = lists => {
    const index = createQuestionNotifications(() => {}, { promptList: async () => ({ ok: true, questions: lists }) });
    index.frame({ type: 'snapshot', notifications: [withheld] });
    return index;
  };
  const now = opened([]);
  await now.refreshIdentities();
  assert.equal(now.values().some(record => record.question), false, 'no question to draw');
  const before = opened([listed]);
  await before.refreshIdentities();
  assert.equal(before.values().some(record => record.question?.question_id === 'q-secret'), true,
    'what the open list used to carry is rebuilt into a plain question');
});

test('history reads only loaded identities, respects surface and thread scope and ignores a stale connection', async () => {
  const calls = [];
  const store = createQuestionNotifications(undefined, {
    notificationList: args => new Promise(resolve => calls.push({ args, resolve })),
  });
  const answers = Array.from({ length: 101 }, (_, index) =>
    ({ eventCase: 'agent-question-answer', notificationId: 'n' + index, questionId: 'q' + index }));
  const first = answers[0];
  const record = { notification_id: 'n0', state: 'answered', producer: 'agent_question.v1',
    surfaced_to_stream_id: 'sample:home', question: { question_id: 'q0', producer_stream_id: 'sample:child',
      state: 'answered', answer: { text: 'Saved' } } };
  store.history([...answers, first, { notificationId: 'not-a-question' }], 'sample:home');
  assert.deepEqual(calls.map(call => call.args.notification_ids.length), [100, 1]);
  store.frame({ type: '__reconnect' });
  calls[0].resolve({ notifications: [record] });
  await Promise.resolve();
  assert.deepEqual(store.history([first], 'sample:home'), []);
  calls[2].resolve({ notifications: [record] });
  await Promise.resolve();
  assert.equal(store.history([first], 'sample:home').length, 1);
  assert.equal(store.history([first], 'sample:child').length, 0);
  assert.equal(store.history([first]).length, 1);
  assert.equal(store.history([{ ...first, questionId: 'other' }]).length, 0);
});
