'use strict';

// The real Web entry: how a page that has just loaded learns its open questions, and what the
// configured Assistant seat offers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const entry = require.resolve('../renderer/next/entry');
const entryRequire = createRequire(entry);
const laneCore = require('../pentacle-chat-core/src/services/workLanes.ts');

const flush = async (turns = 8) => { for (let i = 0; i < turns; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const chat = (id, extra = {}) => ({ stream_id: 'fixture:' + id, title: id, visibility: 'default', session_kind: 'session', session_name: id, host: 'local', ...extra });
const notice = (id, streamId = 'fixture:a') => ({ notification_id: id + '-notice', producer: 'agent_question.v1', state: 'open', title: 'Card ' + id,
  answer_to_stream_id: streamId, question: { question_id: id, producer_stream_id: streamId, spec_id: null, state: 'open',
    response_mode: 'single_choice', options: [{ label: 'Yes', value: 'yes' }] } });

function openPage(t, { cc = {}, config, rows = [chat('a')] } = {}) {
  const dom = new JSDOM('<main id="app"></main>', { url: 'https://fixture.invalid/next/', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  t.after(() => window.close());
  window.innerWidth = 1440;
  window.Map = Map;
  window.fetch = async () => { throw new Error('offline page makes no network requests'); };
  window.requestAnimationFrame = fn => setImmediate(fn);
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.HTMLElement.prototype.setPointerCapture = function () {};
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  if (config) window.__PENTACLE_CONFIG__ = config;
  class Term { loadAddon() {} open() {} attachCustomKeyEventHandler() {} onData() {} write() {} dispose() {} }
  class Addon { fit() {} onContextLoss() {} }
  window.PentacleChatCore = { ...laneCore, MAX_CHAT_ATTACHMENTS: 5 };
  const sharedView = require('./fixtures/shared_chat_view.cjs').installSharedChatView(window);
  window.PentacleChatView = { replaceTranscriptHtml: sharedView.replaceTranscriptHtml,
    renderTranscriptTimelineHtml: id => `<p>Transcript for ${id}</p>`, hydrateFileAttachments: async () => {} };
  window.PentacleChatStore = {
    getState: () => ({ sessions: rows, drafts: {} }), getLimits: () => [], subscribe() {}, getTurnPhase: () => 'idle',
    getTurnState: () => ({ phase: 'idle' }), getWorkingElapsedMs: () => null, canSendQueuedNow: () => false,
    selectSessionDetail: id => ({ transcriptItems: [{ id: 'row' }], toString: () => id }), applyFrame() {}, setFocusedChatStreams() {}, sendTurn() {},
  };
  let frame = () => {}, reconnect = () => {};
  window.cc = {
    getChatStreamState: async () => ({ connected: true, sessions: rows }), promptList: async () => ({ ok: true, questions: [] }),
    onChatStreamFrame(fn) { frame = fn; }, onReconnect(fn) { reconnect = fn; }, onPtyData() {}, requestStreamEvents: async () => ({ ok: true }),
    createPty: async id => 'pty:' + id, killPty: async () => {}, exitCopyMode() {}, writePty() {},
    chatSpawnCatalog: async () => ({ ok: false }), getBuild: async () => null, ...cc,
  };
  window.Function('require', fs.readFileSync(entry, 'utf8'))(id => {
    if (id === '../web_cc') return { installWebCc() {} };
    if (id.startsWith('@xterm/')) return { Terminal: Term, FitAddon: Addon, Unicode11Addon: Addon, WebglAddon: Addon };
    return entryRequire(id);
  });
  const $ = css => window.document.querySelector(css);
  const questions = () => $('.rail [aria-label^="Questions"]');
  return { $, window, questions, frame: value => frame(value), reconnect: value => reconnect(value) };
}

test('a page that loads after the daemon snapshot learns open cards from either open-question read', async t => {
  const listed = { question_id: 'q-listed', notification_id: 'q-listed-notice', producer_stream_id: 'fixture:a', state: 'open',
    envelope: { title: 'Card q-listed', body: 'Pick.', response_mode: 'single_choice', options: [{ label: 'Yes', value: 'yes' }] } };
  const fromList = openPage(t, { cc: { promptList: async () => ({ ok: true, questions: [listed] }) } });
  await flush();
  assert.equal(fromList.questions().dataset.count, '1', 'prompt.list alone');
  fromList.questions().click();
  assert.match(fromList.$('.questions-face').textContent, /Card q-listed/);

  const reads = [];
  const fromNotices = openPage(t, { cc: {
    promptList: async () => ({ ok: false, error: 'busy' }),
    notificationList: async args => { reads.push(JSON.parse(JSON.stringify(args))); return { notifications: [notice('q-noticed'), { notification_id: 'other', producer: 'memory-cadence', state: 'open' }] }; },
  } });
  await flush();
  assert.deepEqual(reads, [{ states: ['open'] }]);
  assert.equal(fromNotices.questions().dataset.count, '1', 'notification.list alone, unrelated notices ignored');
  fromNotices.questions().click();
  assert.match(fromNotices.$('.questions-face').textContent, /Card q-noticed/);
});

test('startup and reconnect without a chat leave completed questions alone', async t => {
  let epoch = 1;
  const reads = [];
  const page = openPage(t, { cc: {
    webConnectionState: () => ({ open: true, epoch }),
    notificationList: async args => { reads.push(JSON.parse(JSON.stringify(args))); return { notifications: [] }; },
  } });
  await flush();
  const startup = reads.splice(0);
  page.reconnect({ epoch: ++epoch });
  await flush();
  assert.deepEqual({ startup, reconnect: reads }, {
    startup: [{ states: ['open'] }], reconnect: [{ states: ['open'] }],
  });
});

test('when both open-question reads fail the page still loads and says the questions could not be read', async t => {
  const page = openPage(t, { cc: {
    promptList: async () => { throw new Error('offline'); },
    notificationList: async () => { throw new Error('offline'); },
  } });
  await flush();
  assert.equal(page.questions().dataset.count, '0');
  page.questions().click();
  assert.match(page.$('.questions-face').textContent, /Questions could not be refreshed/);
  assert.ok(page.$('.questions-face .next-question-retry'));
});

test('a notification read from a lost connection cannot add a card after the reconnect', async t => {
  let epoch = 1;
  const reads = [];
  const page = openPage(t, { cc: {
    webConnectionState: () => ({ open: true, epoch }),
    promptList: async () => ({ ok: false, error: 'busy' }),
    notificationList: ({ states }) => states.includes('open') ? new Promise(resolve => reads.push(resolve)) : Promise.resolve({ notifications: [] }),
  } });
  await flush();
  assert.equal(reads.length, 1);
  epoch = 2;
  page.reconnect({ epoch });
  await flush();
  assert.equal(reads.length, 2, 'the new connection reads again');
  reads[0]({ notifications: [notice('q-old')] });
  await flush();
  assert.equal(page.questions().dataset.count, '0', 'the old reply is dropped');
  reads[1]({ notifications: [notice('q-new')] });
  await flush();
  assert.equal(page.questions().dataset.count, '1');
});

test('the configured Assistant seat offers no Rename or Delete, in the chat list or on its card', async t => {
  const page = openPage(t, { config: { features: { assistantRole: 'persistent-assistant' } },
    rows: [chat('a'), chat('keeper', { role: 'persistent-assistant' })] });
  await flush();
  const open = id => {
    page.frame({ type: 'notification', notification: notice('open-' + id, 'fixture:' + id) });
    page.$('.questions-face .nq-back')?.click();
    page.$(`[data-testid="next-question-row-open-${id}"]`).click();
    page.$(`[data-testid="next-question-heading-open-${id}"]`).click();
    return [...page.window.document.querySelectorAll('.chat-card:not([hidden])')]
      .find(card => card.querySelector('.thread-inner').dataset.streamId === 'fixture:' + id);
  };
  const offered = card => ['Rename', 'Delete'].filter(label => {
    const control = card.querySelector(`.card-head [aria-label=${label}]`);
    return control && !control.hidden;
  });
  assert.deepEqual(offered(open('a')), ['Rename', 'Delete']);
  const keeper = open('keeper');
  assert.deepEqual(offered(keeper), []);

  keeper.querySelector('.next-chat-title').click();
  const row = id => page.$(`.popover:not([hidden]) [data-stream-id="fixture:${id}"]`).closest('.next-chat-row');
  assert.ok(row('a').querySelector('.next-chat-rename') && row('a').querySelector('.next-chat-delete'));
  assert.equal(row('keeper').querySelector('.next-chat-rename'), null);
  assert.equal(row('keeper').querySelector('.next-chat-delete'), null);
});

test('an open question of the Assistant is on screen with its choices, under its chat name', async t => {
  const assistant = chat('assistant', { title: 'Fixture Assistant', session_kind: 'assistant_composite' });
  const listed = { question_id: 'q-own', notification_id: 'q-own-notice', producer_stream_id: assistant.stream_id, state: 'open',
    envelope: { title: 'Which window suits you', body: 'Pick one.', response_mode: 'single_choice',
      options: [{ label: 'Tonight', value: 'tonight' }, { label: 'Tomorrow', value: 'tomorrow' }] } };
  const page = openPage(t, { rows: [assistant], cc: { promptList: async () => ({ ok: true, questions: [listed] }) } });
  await flush();
  assert.equal(page.questions().dataset.count, '1');
  page.questions().click();
  const face = page.$('.questions-face');
  assert.equal(face.hidden, false);
  assert.match(face.textContent, /Which window suits you/);
  assert.match(face.textContent, /Fixture Assistant/);
  assert.match(face.textContent, /Tonight/);
  assert.match(face.textContent, /Tomorrow/);
});
