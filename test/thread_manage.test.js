'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountThreadPanel } = require('../renderer/next/thread_panel');
const { createThreadShellBoundary } = require('../renderer/next/thread_shell_boundary');
const { createThreadRpc } = require('../server/thread_rpc');
const { installSharedChatView } = require('./fixtures/shared_chat_view.cjs');
const wire = require('../pentacle-chat-core/tests/fixtures/thread-wire-v1.json');

const flush = () => new Promise(resolve => setImmediate(resolve));
const id = wire.show.thread_id, namespace = 'a'.repeat(64);
const lead = { stream_id: 'fixture:agent', generation: 'one' };
const RENAME = 'thread_ledger.thread.rename', ARCHIVE = 'thread_ledger.thread.archive.v1';

async function open(t, changes = {}) {
  const dom = new JSDOM('<div id="host"></div>', { pretendToBeVisual: true }), env = dom.window;
  installSharedChatView(env);
  const host = env.document.querySelector('#host'), sent = [];
  const service = { title: 'Existing', state: 'open', revision: 'r1', lead, archive_protocol: 'thread_archive_v1', ...changes };
  const answers = [];
  let closed = 0;
  const cc = { async threadScopeGet() { return { namespace, connectionGeneration: '1' }; },
    async threadList() { return { ...wire.list, threads: wire.list.threads.map(row => row.thread_id === id ? { ...row, title: service.title } : row) }; },
    async threadShow() { return { ...wire.show, ...service }; },
    async threadTimeline() { return wire.timeline; },
    async threadChange(_scope, frame) {
      sent.push(frame);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      if (answer) return { type: frame.type + '.error', thread_id: id, request_id: frame.request_id, error_code: answer };
      if (frame.title) service.title = frame.title;
      return { type: frame.type + '.ok', thread_id: id, request_id: frame.request_id };
    } };
  const boundary = createThreadShellBoundary({ readScope: cc.threadScopeGet });
  const data = new Map();
  const panel = await mountThreadPanel(host, { cc, boundary, env, onClose() { closed++; },
    openStore: async () => ({ close() {}, transact: async work => work({ get: async key => data.get(key), put: async (key, value) => data.set(key, value) }) }) });
  t.after(async () => { await panel.destroy(); env.close(); });
  host.querySelector('[aria-label="Open Existing"]').click();
  for (let i = 0; i < 8; i++) await flush();
  const settle = async () => { for (let i = 0; i < 12; i++) await flush(); };
  const tool = name => host.querySelector(`.card-head [aria-label="${name}"]`);
  return { host, env, service, answers, sent, settle, tool, closed: () => closed,
    notice: () => host.querySelector('.thread-notice')?.textContent.replace('×', '') ?? null,
    again: () => [...host.querySelectorAll('.thread-notice button')].find(button => button.textContent === 'Try again'),
    async rename(name, key = 'Enter') {
      tool('Thread options').click(); tool('Rename').click();
      const input = host.querySelector('.next-chat-edit');
      input.value = name;
      input.dispatchEvent(new env.KeyboardEvent('keydown', { key, bubbles: true }));
      await settle();
    },
    async remove(button = 'confirm') {
      tool('Thread options').click(); tool('Delete').click();
      host.querySelector('.next-chat-' + button).click();
      await settle();
    },
    // Try again asks once more and sends nothing by itself.
    async deleteAgain() {
      const before = sent.length;
      this.again().click(); await settle();
      assert.equal(sent.length, before);
      assert.equal(host.querySelector('.next-chat-question').textContent, 'Delete thread?');
      host.querySelector('.next-chat-confirm').click(); await settle();
    } };
}

test('a saved thread offers Rename and Delete in its header, and cancelling either sends nothing', async t => {
  const s = await open(t);
  assert.equal(s.tool('Rename').hidden, false); assert.equal(s.tool('Delete').disabled, false);
  await s.rename('Something else', 'Escape');
  await s.rename('   ');
  await s.remove('cancel');
  assert.deepEqual(s.sent, []);
  assert.equal(s.host.querySelector('.next-chat-title').textContent, 'Existing');
  assert.equal(s.tool('Close').hidden, false);
  assert.equal(s.closed(), 0);
});

test('Rename saves once and the title stays after the thread is read again', async t => {
  const s = await open(t);
  await s.rename(' Garden plan ');
  assert.deepEqual(s.sent, [{ type: RENAME, thread_id: id, request_id: s.sent[0].request_id, title: 'Garden plan' }]);
  assert.equal(s.host.querySelector('.next-chat-title').textContent, 'Garden plan');
  assert.equal(s.tool('Rename').disabled, false);
  s.answers.push('thread_title_invalid');
  await s.rename('Refused');
  assert.equal(s.notice(), 'Use a name on one line');
  assert.equal(s.host.querySelector('.next-chat-title').textContent, 'Garden plan');
  s.answers.push('thread_lead_handoff_in_flight');
  await s.rename('Second plan');
  assert.equal(s.notice(), 'Not renamedTry again');
  s.again().click();
  await s.settle();
  assert.equal(s.sent.at(-1).title, 'Second plan');
  assert.equal(s.host.querySelector('.next-chat-title').textContent, 'Second plan');
  assert.equal(s.notice(), null);
});

test('Delete names the revision and agent, then leaves the thread', async t => {
  const s = await open(t);
  await s.remove();
  assert.deepEqual(s.sent, [{ type: ARCHIVE, thread_id: id, request_id: s.sent[0].request_id, expected_revision: 'r1', expected_lead: lead }]);
  assert.equal(s.closed(), 1);
});

test('a thread without an agent is archived without naming one', async t => {
  const s = await open(t, { lead: null });
  await s.remove();
  assert.equal(s.sent[0].expected_lead, null);
  assert.equal(s.closed(), 1);
});

test('an agent that changed while the question was open is never closed', async t => {
  const s = await open(t);
  s.tool('Thread options').click(); s.tool('Delete').click();
  s.service.lead = { ...lead, generation: 'two' };
  s.host.querySelector('.next-chat-confirm').click();
  await s.settle();
  assert.deepEqual(s.sent, []);
  assert.equal(s.notice(), 'Not deletedTry again');
  assert.equal(s.closed(), 0);
  s.again().click();
  await s.settle();
  assert.equal(s.host.querySelector('.next-chat-question').textContent, 'Delete thread?', 'the changed thread is asked about again');
  assert.deepEqual(s.sent, []);
});

test('a refused Delete says what to do first, keeps the thread and its draft, and a new try is a new request', async t => {
  const s = await open(t);
  const input = s.host.querySelector('[data-next-message]');
  input.value = 'Draft stays'; input.dispatchEvent(new s.env.Event('input', { bubbles: true }));
  s.answers.push('thread_question_pending', 'thread_accountable_lane_open', 'thread_report_pending', 'thread_close_unsettled');
  await s.remove();
  assert.equal(s.notice(), 'Answer the open question first');
  assert.equal(s.host.querySelector('[data-next-message]').value, 'Draft stays');
  s.host.querySelector('.thread-notice button').click();
  assert.equal(s.notice(), null);
  await s.remove();
  assert.equal(s.notice(), 'Work is still open');
  assert.notEqual(s.sent[0].request_id, s.sent[1].request_id);
  await s.remove();
  assert.equal(s.notice(), 'Review the open report first');
  await s.remove();
  assert.equal(s.notice(), 'Not deletedTry again');
  assert.equal(s.closed(), 0);
  await s.deleteAgain();
  assert.equal(s.sent.length, 5);
  assert.equal(s.closed(), 1);
});

test('after a lost answer Delete repeats the same request while the thread is unchanged', async t => {
  const s = await open(t);
  s.answers.push(new Error('Thread read timed out'));
  await s.remove();
  assert.equal(s.notice(), 'Try again', 'it may be deleted');
  await s.deleteAgain();
  assert.deepEqual(s.sent[1], s.sent[0]);
  assert.equal(s.closed(), 1);
});

test('a thread reopened after a lost answer gets a new request, and a finished one none', async t => {
  for (const [state, count] of [['open', 2], ['finished', 1]]) {
    const s = await open(t);
    s.answers.push(new Error('Thread read timed out'));
    await s.remove();
    Object.assign(s.service, { revision: 'r9', state });
    await s.remove();
    assert.equal(s.sent.length, count);
    if (count === 2) {
      assert.equal(s.sent[1].expected_revision, 'r9');
      assert.notEqual(s.sent[1].request_id, s.sent[0].request_id);
    }
    assert.equal(s.closed(), 1);
  }
});

test('Delete is hidden until the daemon offers it', async t => {
  const s = await open(t, { archive_protocol: undefined });
  assert.equal(s.tool('Delete').hidden, true);
  s.tool('Delete').click();
  assert.equal(s.host.querySelector('.next-chat-ask'), null);
  assert.equal(s.tool('Rename').hidden, false);
});

test('an offer withdrawn while the question is open sends nothing', async t => {
  const s = await open(t);
  s.tool('Thread options').click(); s.tool('Delete').click();
  s.service.archive_protocol = undefined;
  s.host.querySelector('.next-chat-confirm').click();
  await s.settle();
  assert.deepEqual(s.sent, []);
  assert.equal(s.notice(), 'Not deleted');
  assert.equal(s.closed(), 0);
});

test('the Web change route forwards only complete changes of one scope and returns a refusal by its code', async () => {
  const sender = {}, calls = [];
  let refuse = null, current = true;
  const rpc = createThreadRpc({ authority: { isCurrent: (who, scope) => current && who === sender && scope === namespace },
    client: { async sendCommand(payload, prefix, options) {
      options.beforeSend(); calls.push({ payload, prefix, options });
      if (refuse) throw { type: prefix + '.error', request_id: payload.request_id, error_code: refuse, error: 'Internal message' };
      return { type: prefix + '.ok', thread_id: payload.thread_id, request_id: payload.request_id, text: 'fixture:agent' };
    } } });
  const archive = { type: ARCHIVE, thread_id: id, request_id: 'a', expected_revision: 'r', expected_lead: lead };
  assert.deepEqual(await rpc.change({ sender }, namespace, archive), { type: ARCHIVE + '.ok', thread_id: id, request_id: 'a' });
  assert.deepEqual(calls[0].payload, archive); assert.equal(calls[0].options.requestId, 'a');
  for (const invalid of [{ type: 'thread_ledger.thread.finish' }, { type: 'constructor' }, { expected_revision: '' }, { expected_lead: undefined },
    { expected_lead: { stream_id: 'x' } }, { force: true }, { thread_id: '' }, { request_id: null }])
    await assert.rejects(rpc.change({ sender }, namespace, { ...archive, ...invalid }));
  await assert.rejects(rpc.change({ sender }, namespace, { type: RENAME, thread_id: id, request_id: 'b', title: '' }));
  assert.equal(calls.length, 1);
  refuse = 'thread_question_pending';
  assert.deepEqual(await rpc.change({ sender }, namespace, archive), { type: ARCHIVE + '.error', thread_id: id, request_id: 'a', error_code: refuse });
  refuse = 'thread_ledger_unauthorized';
  await assert.rejects(rpc.change({ sender }, namespace, archive));
  current = false;
  await assert.rejects(rpc.change({ sender }, namespace, archive), /scope/);
});

for (const when of ['before Try again', 'between two reads'])
  test(`after a lost answer a thread that changed ${when} is never deleted without a new question`, async t => {
    const s = await open(t); s.answers.push(new Error('timeout'));
    await s.remove(); assert.equal(s.notice(), 'Try again');
    let reads = 0;
    Object.defineProperty(s.service, 'revision', { enumerable: true, get: () => ++reads === 1 && when !== 'before Try again' ? 'r1' : 'r9' });
    s.again().click(); await s.settle();
    assert.deepEqual(s.sent.map(frame => frame.expected_revision), ['r1']);
    assert.ok(s.host.querySelector('.next-chat-question'));
  });
