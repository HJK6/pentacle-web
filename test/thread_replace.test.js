'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountThreadPanel } = require('../renderer/next/thread_panel');
const { createThreadShellBoundary } = require('../renderer/next/thread_shell_boundary');
const { createThreadRpc } = require('../server/thread_rpc');
const { agentName, readReplacement, rerouted } = require('../renderer/next/thread_replace');
const { fakeIndexedDB } = require('./helpers/thread_indexed_db');
const { openThreadIndexedStore } = require('../renderer/next/thread_indexed_store');
const { installSharedChatView } = require('./fixtures/shared_chat_view.cjs');
const wire = require('../pentacle-chat-core/tests/fixtures/thread-wire-v1.json');

const flush = () => new Promise(resolve => setImmediate(resolve));
const id = wire.show.thread_id, namespace = 'a'.repeat(64);
const REPLACE = 'thread_ledger.thread.replace.v1', DISMISS = 'thread_ledger.thread.replace.dismiss.v1';
const lead = { stream_id: 'fixture:agent', generation: 'one' }, next = { stream_id: 'fixture:next', generation: 'two' };
const target = { host: 'host-a', provider: 'codex', model: 'gpt-6.3-astra', effort: 'high', catalog_version: 'v1',
  resolution_source: 'explicit_override', account: 'ours' };
const catalog = { catalog_version: 'v1', profiles: { desktop_manual: { codex: ['gpt-6.3-astra', 'high'], claude: ['claude-fable-5', 'high'] } },
  models: { codex: { 'gpt-6.3-astra': { efforts: ['high', 'max'] } }, claude: { 'claude-fable-5': { efforts: ['high'] } } },
  account_status: { defaults: [{ host: 'host-a', provider: 'codex', alias: 'ours' }],
    accounts: [{ host: 'host-a', provider: 'codex', alias: 'ours', active: true, enabled: true, health: 'healthy' }] } };

async function open(t, changes = {}) {
  const dom = new JSDOM('<div id="host" class="card"></div>', { pretendToBeVisual: true }), env = dom.window;
  installSharedChatView(env);
  env.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  env.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const timers = new Map(); let timerId = 0, clock = 0;
  env.setTimeout = (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; };
  env.clearTimeout = key => timers.delete(key);
  env.performance.now = () => clock;
  const host = env.document.querySelector('#host'), sent = [], appended = [], answers = [];
  const service = { lead, lead_qualifies: true, append_protocol: 'composite_v2', append_target: null, pending_protocol: 'composite_v2',
    replacement_protocol: 'thread_replace_v1', ...changes };
  const cc = { async threadScopeGet() { return { namespace, connectionGeneration: '1' }; },
    async threadList() { return wire.list; },
    async threadShow() { return structuredClone({ ...wire.show, ...service }); },
    async threadTimeline() { return { ...wire.timeline, entries: [...appended.map(frame => ({ ...wire.timeline.entries[1], subject_id: 'saved', request_id: frame.request_id,
      happened_at: '2027-01-01T00:00:00Z', full_text: true, text: frame.input })), ...wire.timeline.entries] }; },
    async threadPending(_scope, thread_id, request_id) { return { type: 'thread_ledger.thread.pending.v2.ok', thread_id, request_id, pending: [], next_key: null }; },
    async threadStatusV2() { throw new Error('No answer'); },
    async threadAppend(_scope, frame) { appended.push(frame); return { type: frame.type + '.ok', thread_id: id, request_id: frame.request_id, state: 'saved', dispatch_id: 'd' }; },
    async threadChange(_scope, frame) {
      sent.push(frame);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      if (answer) return { type: frame.type + '.error', thread_id: id, request_id: frame.request_id, error_code: answer };
      if (frame.type === DISMISS) delete service.replacement;
      else run('pausing');
      return { type: frame.type + '.ok', thread_id: id, request_id: frame.request_id };
    } };
  function run(state, extra = {}) {
    service.replacement = { operation_id: 'op', state, started_at: '2026-01-01T00:00:00Z', elapsed_ms: 8000, target, ...extra };
    if (['failed', 'complete'].includes(state)) service.replacement_protocol = 'thread_replace_v1'; else delete service.replacement_protocol;
  }
  const boundary = createThreadShellBoundary({ readScope: cc.threadScopeGet });
  const prompts = new Map();
  let version = 'v1';
  const indexedDB = fakeIndexedDB();
  const panel = await mountThreadPanel(host, { cc, boundary, env, openStore: () => openThreadIndexedStore({ indexedDB, name: 'fixture' }),
    replaceView: { prompts, async choices() { return { catalog: { ...catalog, catalog_version: version }, machineOptions: [{ id: 'host-a', label: 'First' }], accountLabels: { codex: { ours: 'Personal' } } }; },
      agent: value => value?.generation === 'one' ? { model: 'claude-fable-5', effort: 'high', host: 'host-a', alive: true } : null } });
  t.after(async () => { await panel.destroy(); env.close(); });
  const settle = async () => { for (let i = 0; i < 40; i++) await flush(); };
  host.querySelector('[aria-label="Open Existing"]').click();
  await settle();
  const $ = selector => host.querySelector(selector);
  return { env, host, $, service, sent, appended, answers, prompts, run, settle, catalogVersion: next => { version = next; },
    row: () => $('.thread-replace').hidden ? null : [...$('.thread-replace').querySelectorAll('span')].filter(el => !el.hidden).map(el => el.textContent).join(' '),
    swap: () => $('[aria-label="Change agent"]'),
    options: () => $('[aria-label="Thread options"]'),
    delays: () => [...timers.values()].map(item => item.ms),
    async poll(ms) {
      clock += ms;
      const due = [...timers].filter(([, item]) => item.ms <= ms);
      for (const [key] of due) timers.delete(key);
      for (const [, item] of due) item.fn();
      await settle();
    },
    async choose() {
      this.options().click(); this.swap().click(); await settle();
      $('[data-testid="set-provider-codex"]').click();
      $('[data-testid="set-model-gpt-6.3-astra"]').click();
      await settle();
    } };
}

test('names and states come from the daemon and an unknown state never claims progress', () => {
  assert.equal(agentName('gpt-6.3-astra'), 'Astra'); assert.equal(agentName('claude-fable-5'), 'Fable 5'); assert.equal(agentName(undefined), '');
  const read = state => readReplacement({ replacement: { operation_id: 'op', state, target } })?.state;
  for (const state of ['pausing', 'starting', 'confirming', 'moving', 'closing']) assert.equal(read(state), 'running');
  assert.deepEqual(['failed', 'complete', 'recovery', 'other'].map(read), ['failed', 'complete', 'desk', 'desk']);
  assert.equal(readReplacement({ replacement: { state: 'failed' } }), null);
  assert.equal(rerouted({ state: 'open', lead }, { state: 'open', lead: next }), false, 'an ordinary change keeps its own path');
  assert.equal(rerouted({ state: 'open', lead, replacement: {} }, { state: 'open', lead: next }), true);
});

test('Swap model offers the picker, keeps the prompt across a dismissal and sends one complete request', async t => {
  const s = await open(t);
  assert.equal(s.swap().parentElement.getAttribute('role'), 'menu');
  await s.choose();
  const dialog = s.$('dialog');
  assert.match(dialog.textContent, /Swap model/); assert.match(dialog.textContent, /From Fable 5 · High/);
  assert.equal(dialog.querySelector('.start').textContent, 'Swap to Astra');
  const field = dialog.querySelector('textarea');
  field.value = 'Keep it short'; field.dispatchEvent(new s.env.Event('input', { bubbles: true }));
  dialog.querySelector('[data-testid="set-effort-max"]').click();
  assert.equal(s.$('dialog textarea'), field, 'a choice keeps the prompt box');
  s.$('dialog [aria-label=Close]').click();
  assert.equal(s.$('dialog'), null); assert.deepEqual(s.sent, []);
  assert.equal(s.env.document.activeElement, s.options());
  await s.choose();
  assert.equal(s.$('dialog textarea').value, 'Keep it short');
  s.$('dialog .start').click(); await s.settle();
  assert.deepEqual(s.sent, [{ type: REPLACE, thread_id: id, request_id: s.sent[0].request_id, expected_lead: lead, target, prompt: 'Keep it short' }]);
  assert.equal(s.$('dialog'), null); assert.equal(s.prompts.size, 0);
  assert.equal(s.row(), 'Starting Astra 00:08');
  assert.equal(s.swap().disabled, true);
});

test('a refused choice stays in the picker with one short line, and another choice is a new request', async t => {
  const s = await open(t);
  s.answers.push('thread_replacement_unchanged');
  await s.choose();
  s.$('dialog .start').click(); await s.settle();
  assert.match(s.$('dialog [role=alert]').textContent, /^Astra is already here\.$/);
  s.$('[data-testid="set-effort-max"]').click();
  s.$('dialog .start').click(); await s.settle();
  assert.equal(s.sent.length, 2); assert.notEqual(s.sent[0].request_id, s.sent[1].request_id); assert.equal(s.sent[1].target.effort, 'max');
});

test('after a stale catalog the same choice goes out again with the current version', async t => {
  const s = await open(t);
  s.answers.push('spawn_catalog_version_conflict');
  await s.choose();
  s.catalogVersion('v2');
  s.$('dialog .start').click(); await s.settle();
  assert.equal(s.$('dialog [role=alert]').textContent, 'Astra couldn’t start.');
  s.$('dialog .start').click(); await s.settle();
  assert.deepEqual(s.sent.map(frame => frame.target.catalog_version), ['v1', 'v2']);
  assert.notEqual(s.sent[0].request_id, s.sent[1].request_id);
  assert.equal(s.$('dialog'), null);
});

test('after a lost answer the same choice repeats the same request', async t => {
  const s = await open(t);
  s.answers.push(new Error('Thread read timed out'));
  await s.choose();
  s.$('dialog .start').click(); await s.settle();
  assert.equal(s.$('dialog [role=alert]').textContent, 'Try again.');
  s.$('dialog .start').click(); await s.settle();
  assert.deepEqual(s.sent[1], s.sent[0]);
});

test('the clock counts from the daemon’s start, checks every two seconds, and a completed change ends the row', async t => {
  const s = await open(t);
  s.run('starting');
  await s.poll(5000);
  assert.equal(s.row(), 'Starting Astra 00:08');
  assert.ok(s.delays().includes(2000));
  await s.poll(1000);
  assert.equal(s.row(), 'Starting Astra 00:09');
  s.run('confirming', { elapsed_ms: 9500 });
  await s.poll(2000);
  assert.equal(s.row(), 'Starting Astra 00:11', 'a late report never sets the clock back');
  s.run('complete'); s.service.lead = next;
  await s.poll(2000);
  assert.equal(s.row(), null);
  assert.equal(s.swap().disabled, false);
  const input = s.$('[data-next-message]');
  assert.ok(input, 'the thread takes messages for the new agent');
});

test('a message sent during the change is saved on the thread and waits for the new agent', async t => {
  const s = await open(t);
  s.run('starting');
  await s.poll(5000);
  const input = s.$('[data-next-message]');
  input.value = 'Under eight seconds'; input.dispatchEvent(new s.env.Event('input', { bubbles: true })); await s.settle();
  s.$('[data-next-send]').click(); await s.settle();
  assert.equal(s.appended.length, 1); assert.equal(s.appended[0].input, 'Under eight seconds');
  assert.match(s.$('.threads-history').textContent, /Under eight seconds[\s\S]*Waiting for Astra/);
  assert.equal(s.host.classList.contains('thread-replacing'), true);
});

test('a failed change says who is still here, and Try again repeats the choice as a new request', async t => {
  const s = await open(t);
  s.run('failed', { error: 'thread_replacement_unanswered', prompt: 'Keep it short' });
  await s.poll(5000);
  assert.equal(s.row(), 'Astra couldn’t start. Fable 5 is still here.');
  s.answers.push('thread_revision_conflict');
  s.$('.thread-replace-again').click(); await s.settle();
  assert.equal(s.row(), 'Astra couldn’t start. Fable 5 is still here.');
  s.$('.thread-replace-again').click(); await s.settle();
  assert.deepEqual(s.sent[1], { type: REPLACE, thread_id: id, request_id: s.sent[1].request_id, expected_lead: lead, target, prompt: 'Keep it short' });
  assert.equal(s.row(), 'Starting Astra 00:08');
});

test('Try again on the row follows changed models without another press', async t => {
  const s = await open(t);
  s.run('failed');
  await s.poll(5000);
  s.answers.push('spawn_catalog_version_conflict');
  s.catalogVersion('v2');
  s.$('.thread-replace-again').click(); await s.settle();
  assert.deepEqual(s.sent.map(frame => frame.target.catalog_version), [target.catalog_version, 'v2']);
  assert.equal(s.row(), 'Starting Astra 00:08');
});

test('× puts a failed change away and changes nothing else', async t => {
  const s = await open(t);
  s.run('failed');
  await s.poll(5000);
  s.$('[aria-label="Cancel handoff"]').click(); await s.settle();
  assert.deepEqual(s.sent, [{ type: DISMISS, thread_id: id, request_id: s.sent[0].request_id, operation_id: 'op' }]);
  assert.equal(s.row(), null);
});

test('a change that needs the desk offers no Try again', async t => {
  const s = await open(t);
  s.run('recovery');
  await s.poll(5000);
  assert.equal(s.row(), 'Change not finished');
  assert.equal(s.$('.thread-replace-again').hidden, true); assert.equal(s.$('.thread-replace-dismiss').hidden, true);
});

test('without the daemon’s offer there is no button', async t => {
  const s = await open(t, { replacement_protocol: undefined });
  assert.equal(s.swap().hidden, true);
});

test('the Web change route checks a replacement before it is sent', async () => {
  const sender = {}, calls = [];
  const rpc = createThreadRpc({ authority: { isCurrent: () => true }, client: { async sendCommand(payload, prefix) {
    calls.push(payload); return { type: prefix + '.ok', thread_id: id, request_id: payload.request_id }; } } });
  const frame = { type: REPLACE, thread_id: id, request_id: 'r', expected_lead: lead, target };
  await rpc.change({ sender }, namespace, frame);
  await rpc.change({ sender }, namespace, { ...frame, prompt: 'Words' });
  await rpc.change({ sender }, namespace, { type: DISMISS, thread_id: id, request_id: 'd', operation_id: 'op' });
  for (const bad of [{ expected_lead: null }, { prompt: ' '.repeat(0) }, { target: { ...target, effort: '' } }, { target: { ...target, force: 'yes' } }, { target: undefined }])
    await assert.rejects(rpc.change({ sender }, namespace, { ...frame, ...bad }));
  assert.equal(calls.length, 3);
});

test('Change agent can restart the current model in one request', async t => {
  const s = await open(t);
  s.options().click(); s.swap().click(); await s.settle();
  s.$('[data-testid="set-provider-claude"]').click();
  s.$('[data-testid="set-model-claude-fable-5"]').click();
  await s.settle();
  s.$('dialog .start').click(); await s.settle();
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].target.model, 'claude-fable-5');
  assert.equal(s.sent[0].target.effort, 'high');
});
