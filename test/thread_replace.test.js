'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountThreadPanel } = require('../renderer/next/thread_panel');
const { createThreadShellBoundary } = require('../renderer/next/thread_shell_boundary');
const { createThreadRpc } = require('../server/thread_rpc');
const { agentName, createChangeRequests, createThreadReplace, readReplacement, rerouted } = require('../renderer/next/thread_replace');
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

async function open(t, changes = {}, view = {}) {
  const dom = new JSDOM('<div id="host" class="card"></div>', { pretendToBeVisual: true }), env = dom.window;
  installSharedChatView(env);
  env.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  env.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const timers = new Map(); let timerId = 0, clock = 0;
  env.setTimeout = (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; };
  env.clearTimeout = key => timers.delete(key);
  env.performance.now = () => clock;
  const host = env.document.querySelector('#host'), sent = [], appended = [], answers = [], shows = [];
  const service = { lead, lead_qualifies: true, append_protocol: 'composite_v2', append_target: null, pending_protocol: 'composite_v2',
    replacement_protocol: 'thread_replace_v1', ...changes };
  const cc = { async threadScopeGet() { return { namespace, connectionGeneration: '1' }; },
    async threadList() { return wire.list; },
    async threadShow() { const shown = structuredClone({ ...wire.show, ...service }); await shows.shift(); return shown; },
    async threadTimeline() { return { ...wire.timeline, entries: [...appended.map(frame => ({ ...wire.timeline.entries[1], subject_id: 'saved', request_id: frame.request_id,
      happened_at: '2027-01-01T00:00:00Z', full_text: true, text: frame.input })), ...wire.timeline.entries] }; },
    async threadPending(_scope, thread_id, request_id) { return { type: 'thread_ledger.thread.pending.v2.ok', thread_id, request_id, pending: [], next_key: null }; },
    async threadStatusV2() { throw new Error('No answer'); },
    async threadAppend(_scope, frame) { appended.push(frame); return { type: frame.type + '.ok', thread_id: id, request_id: frame.request_id, state: 'saved', dispatch_id: 'd' }; },
    async threadChange(_scope, frame) {
      sent.push(frame);
      const answer = await answers.shift();
      if (answer instanceof Error) throw answer;
      if (answer && typeof answer !== 'function') return { type: frame.type + '.error', thread_id: id, request_id: frame.request_id, error_code: answer };
      if (typeof answer === 'function') answer();
      else if (frame.type === DISMISS) delete service.replacement;
      else run('pausing', { request_id: frame.request_id, prompt: frame.prompt });
      return { type: frame.type + '.ok', thread_id: id, request_id: frame.request_id };
    } };
  function run(state, extra = {}) {
    service.replacement = { operation_id: 'op', state, started_at: '2026-01-01T00:00:00Z', elapsed_ms: 8000, target, ...extra };
    if (['failed', 'complete'].includes(state)) service.replacement_protocol = 'thread_replace_v1'; else delete service.replacement_protocol;
  }
  const boundary = createThreadShellBoundary({ readScope: cc.threadScopeGet });
  const prompts = view.prompts || new Map();
  const indexedDB = fakeIndexedDB();
  const panel = await mountThreadPanel(host, { cc, boundary, env, openStore: () => openThreadIndexedStore({ indexedDB, name: 'fixture' }),
    replaceView: { prompts, async choices() { return { catalog, machineOptions: [{ id: 'host-a', label: 'First' }], accountLabels: { codex: { ours: 'Personal' } } }; },
      ...view,
      agent: value => value?.generation === 'one' ? { model: 'claude-fable-5', effort: 'high', host: 'host-a', alive: true } : null } });
  t.after(async () => { await panel.destroy(); env.close(); });
  const settle = async () => { for (let i = 0; i < 40; i++) await flush(); };
  host.querySelector('[aria-label="Open Existing"]').click();
  await settle();
  const $ = selector => host.querySelector(selector);
  return { env, host, panel, cc, shows, $, service, sent, appended, answers, prompts, run, settle,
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

const lost = () => new Error('Thread read timed out');
const held = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
async function swap(s, words, effort = 'high') {
  await s.choose();
  const field = s.$('dialog textarea');
  if (words !== undefined) { field.value = words; field.dispatchEvent(new s.env.Event('input', { bubbles: true })); }
  s.$(`[data-testid="set-effort-${effort}"]`).click();
  s.$('dialog .start').click(); await s.settle();
}
const press = async (s, name) => { s.$('.thread-replace-' + name).click(); await s.settle(); };
// What the row says and offers, whether another change can start, and the words in the picker.
const stands = s => [s.row(), ...['again', 'dismiss'].filter(name => s.row() !== null && !s.$('.thread-replace-' + name).hidden),
  s.swap().disabled ? 'closed' : 'open', ...s.prompts.values()];
const createThreadReplaceFor = (s, view) => createThreadReplace({ cc: s.cc, namespace, nextId: () => 'again', now: () => 0, ...view });
const FAILED = 'Astra couldn’t start. Fable 5 is still here.';

test('the picker closes at the tap and a refusal stands in the row with its reason', async t => {
  for (const [code, reason] of [['thread_replacement_unchanged', 'Already here.'], ['thread_revision_conflict', 'Couldn’t start.'],
    ['spawn_catalog_version_conflict', 'The models changed. Open Thread options and choose Change agent again to see the current models.']]) {
    const s = await open(t), answer = held();
    s.answers.push(answer.promise);
    await swap(s, 'Keep it short');
    assert.equal(s.$('dialog'), null);
    assert.deepEqual(stands(s), ['Starting Astra 00:00', 'closed']);
    answer.release(code); await s.settle();
    assert.deepEqual(stands(s), [reason, 'dismiss', 'open', 'Keep it short']);
    await press(s, 'dismiss');
    assert.deepEqual(stands(s), [null, 'open', 'Keep it short'], '× puts away the note, not the words');
    await swap(s, undefined, 'max');
    assert.equal(s.sent.length, 2); assert.notEqual(s.sent[1].request_id, s.sent[0].request_id);
    assert.equal(s.sent[1].target.effort, 'max'); assert.equal(s.sent[1].prompt, 'Keep it short');
  }
});

test('without an answer only the same request can go out again', async t => {
  const s = await open(t);
  s.answers.push(lost(), lost());
  await swap(s, 'Keep it short');
  for (let i = 1; i < 3; i++) {
    assert.deepEqual(stands(s), ['Try again.', 'again', 'closed']);
    await press(s, 'again');
    assert.deepEqual(s.sent[i], s.sent[0]);
  }
  assert.deepEqual(stands(s), ['Starting Astra 00:08', 'closed']);
});

for (const [state, row] of [['starting', ['Starting Astra 00:08', 'closed']], ['failed', [FAILED, 'again', 'dismiss', 'open']], ['complete', [null, 'open']]])
  for (const first of ['the answer', 'the change']) test(`a lost answer: ${first} comes first and the change shows as ${state}`, async t => {
    const s = await open(t), answer = held();
    s.answers.push(answer.promise);
    await swap(s, 'Keep it short');
    const show = async () => {
      s.run(state, { request_id: s.sent[0].request_id, prompt: 'Keep it short' });
      if (state === 'complete') s.service.lead = next;
      await s.poll(5000);
    };
    if (first === 'the change') await show();
    answer.release(lost()); await s.settle();
    if (first === 'the answer') await show();
    assert.deepEqual(stands(s).slice(1), row.slice(1)); assert.equal(s.row()?.slice(0, 9), row[0]?.slice(0, 9));
    if (state !== 'failed') return;
    await swap(s, undefined, 'max');
    assert.equal(s.sent[1].target.effort, 'max'); assert.equal(s.sent[1].prompt, undefined, 'the failed change holds its words');
  });

test('the change of somebody else never ends a request, also with the same words', async t => {
  const s = await open(t);
  s.answers.push(lost(), 'thread_revision_conflict');
  await swap(s, 'Keep it short');
  s.run('starting', { prompt: 'Keep it short' }); await s.poll(5000);
  assert.deepEqual(stands(s).slice(1), ['closed']);
  s.run('complete', { prompt: 'Keep it short' }); s.service.lead = next; await s.poll(5000);
  assert.deepEqual(stands(s), ['Try again.', 'again', 'closed']);
  await press(s, 'again');
  assert.deepEqual(s.sent[1], s.sent[0]);
  assert.deepEqual(stands(s), ['Couldn’t start.', 'dismiss', 'open', 'Keep it short']);
});

test('an answered request ends with the next read, also when its change is already gone', async t => {
  const s = await open(t), early = held(), late = held();
  s.run('failed', { prompt: 'Old words' }); await s.poll(5000);
  s.shows.push(early.promise); void s.poll(5000); await s.settle();
  const answer = held(); s.answers.push(answer.promise);
  await swap(s, 'New words', 'max');
  s.shows.push(late.promise);
  answer.release(); await s.settle();
  early.release(); await s.settle();
  assert.match(s.row(), /^Starting Astra/, 'a read from before the answer says nothing');
  delete s.service.replacement; s.service.replacement_protocol = 'thread_replace_v1';
  late.release(); await s.poll(5000); await s.poll(5000);
  assert.deepEqual(stands(s), [null, 'open']);
});

for (const late of ['a lost answer', 'a refusal']) test(`reopening the thread before ${late} shows one and the same request`, async t => {
  const view = { requests: createChangeRequests(), prompts: new Map() }, answer = held();
  const failed = { replacement: { operation_id: 'old', state: 'failed', elapsed_ms: 8000, target, prompt: 'Old words' } };
  const s = await open(t, failed, view);
  s.answers.push(answer.promise);
  await swap(s, 'New words', 'max');
  await s.panel.destroy();
  const back = await open(t, failed, view);
  assert.deepEqual(stands(back).slice(1), ['closed']); assert.match(back.row(), /^Starting Astra/);
  answer.release(late === 'a refusal' ? 'thread_replacement_pending' : lost()); await back.settle();
  if (late === 'a refusal') {
    assert.deepEqual(stands(back), ['Couldn’t start.', 'dismiss', 'open', 'New words']);
    await press(back, 'dismiss');
    assert.deepEqual(stands(back), [FAILED, 'again', 'dismiss', 'open', 'New words']);
  } else {
    assert.deepEqual(stands(back), ['Try again.', 'again', 'closed']);
    await press(back, 'again');
    assert.deepEqual(back.sent[0], s.sent[0]);
  }
});

test('Try again on a failed change never touches the words in the picker', async t => {
  const s = await open(t);
  s.run('failed', { prompt: 'Old words' }); await s.poll(5000);
  await s.choose();
  const field = s.$('dialog textarea');
  field.value = 'A new draft'; field.dispatchEvent(new s.env.Event('input', { bubbles: true }));
  s.$('dialog [aria-label=Close]').click();
  s.answers.push('thread_replacement_pending');
  await press(s, 'again');
  assert.equal(s.sent[0].prompt, 'Old words');
  assert.deepEqual(stands(s), ['Couldn’t start.', 'again', 'dismiss', 'open', 'A new draft']);
  await press(s, 'again');
  assert.equal(s.sent[1].prompt, 'Old words'); assert.notEqual(s.sent[1].request_id, s.sent[0].request_id);
});

for (const seen of ['starting', 'failed']) test(`a refused Try again never sends the change that somebody else made meanwhile, first seen ${seen}`, async t => {
  const s = await open(t), other = { operation_id: 'other', target: { ...target, effort: 'max' }, prompt: 'Other words' };
  s.run('failed', { operation_id: 'first', prompt: 'My words' }); await s.poll(5000);
  s.answers.push('thread_replacement_pending', 'thread_replacement_pending');
  await press(s, 'again');
  assert.deepEqual(stands(s), ['Couldn’t start.', 'again', 'dismiss', 'open']);
  await press(s, 'again');
  assert.deepEqual(s.sent.map(frame => frame.prompt), ['My words', 'My words'], 'the refused change is still the latest');
  if (seen === 'starting') { s.run('starting', other); await s.poll(5000); assert.equal(s.row(), 'Starting Astra 00:08'); }
  s.run('failed', other); await s.poll(5000);
  assert.deepEqual(stands(s), [FAILED, 'again', 'dismiss', 'open'], 'the row is about the other change');
  assert.equal(s.sent.length, 2);
  await press(s, 'again');
  assert.equal(s.sent[2].prompt, 'Other words'); assert.equal(s.sent[2].target.effort, 'max');
});

test('the buttons of a refused Try again send nothing once another change is known', async t => {
  const s = await open(t), made = createThreadReplaceFor(s, { requests: createChangeRequests() });
  const show = (operation_id, state = 'failed') => made.observe(id, { lead, replacement_protocol: 'thread_replace_v1',
    replacement: operation_id && { operation_id, state, target, prompt: operation_id } });
  show('first');
  s.answers.push('thread_replacement_pending');
  await made.view(id).op.again(); await s.settle();
  const { state, again, dismiss } = made.view(id).op;
  assert.equal(state, 'refused');
  for (const [other, now] of [['other', 'failed'], [null, undefined]]) {
    show(other);
    again(); dismiss(); await s.settle();
    assert.deepEqual(s.sent.map(frame => frame.prompt), ['first']);
    assert.equal(made.view(id).op?.state, now);
  }
});

test('a button whose row is no longer true sends nothing', async t => {
  const s = await open(t), view = { requests: createChangeRequests(), prompts: new Map() };
  const made = createThreadReplaceFor(s, view);
  made.observe(id, { lead, replacement_protocol: 'thread_replace_v1', replacement: { operation_id: 'a', state: 'failed', target } });
  const { again, dismiss } = made.view(id).op;
  made.observe(id, { lead, replacement_protocol: 'thread_replace_v1', replacement: { operation_id: 'b', state: 'failed', target } });
  again(); dismiss(); await s.settle();
  assert.deepEqual(s.sent, []);
  made.view(id).op.again();
  const count = s.sent.length;
  again(); dismiss(); await s.settle();
  assert.equal(s.sent.length, count, 'a request on its way');
});

test('a lost answer to × leaves the failed change as it is', async t => {
  const s = await open(t);
  s.run('failed'); await s.poll(5000);
  s.answers.push(lost());
  await press(s, 'dismiss');
  assert.deepEqual(stands(s), [FAILED, 'again', 'dismiss', 'open']);
  await press(s, 'dismiss');
  assert.deepEqual(stands(s), [null, 'open']);
});

test('with a service that does not show the request, the same request asks once more', async t => {
  const s = await open(t);
  s.answers.push(lost());
  await swap(s, 'Keep it short');
  s.run('failed', { prompt: 'Keep it short' }); await s.poll(5000);
  assert.deepEqual(stands(s), ['Try again.', 'again', 'closed']);
  s.answers.push(() => {}); // The service answers a repeated request with the change that it already made.
  await press(s, 'again');
  assert.deepEqual(s.sent[1], s.sent[0]);
  assert.deepEqual(stands(s), [FAILED, 'again', 'dismiss', 'open']);
});

test('a model list that fails to load never shows the technical reason', async t => {
  const s = await open(t, {}, { async choices() { throw new Error('websocket 1006 before reply'); } });
  s.options().click(); s.swap().click(); await s.settle();
  assert.equal(s.$('.thread-replace-body').textContent, 'Unable to load models');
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
  assert.match(s.row(), /^Couldn’t start\.$/);
  s.$('.thread-replace-again').click(); await s.settle();
  assert.deepEqual(s.sent[1], { type: REPLACE, thread_id: id, request_id: s.sent[1].request_id, expected_lead: lead, target, prompt: 'Keep it short' });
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
  assert.match(s.row(), /^Change not finished$/);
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
