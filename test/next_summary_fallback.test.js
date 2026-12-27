'use strict';

// The real Web entry with the real chat store: an answer known only from the chat list's
// summary is shown as written, and the transcript that follows takes its place without a
// second row or a shorter one in between.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const entry = require.resolve('../renderer/next/entry');
const entryRequire = createRequire(entry);
const fixture = require('../pentacle-chat-core/tests/fixtures/summary-fallback-frames.json');
const chatCoreBundle = require('esbuild').buildSync({
  entryPoints: [require.resolve('../renderer/src/chat_core_entry.ts')],
  bundle: true, format: 'iife', platform: 'browser', write: false,
}).outputFiles[0].text;

const flush = async (turns = 12) => { for (let i = 0; i < turns; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const STREAM = fixture.session.stream_id;

test('a multiline Markdown answer keeps its form from the summary to the transcript, one row throughout', async t => {
  const dom = new JSDOM('<main id="app"></main>', { url: 'https://fixture.invalid/next/', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  t.after(() => window.close());
  window.innerWidth = 1440;
  window.Map = Map;
  window.structuredClone = structuredClone;
  window.fetch = async () => { throw new Error('offline page makes no network requests'); };
  window.requestAnimationFrame = fn => setImmediate(fn);
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.HTMLElement.prototype.setPointerCapture = function () {};
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  class Term { loadAddon() {} open() {} attachCustomKeyEventHandler() {} onData() {} write() {} dispose() {} }
  class Addon { fit() {} onContextLoss() {} }
  const session = working => ({ ...fixture.session, working, visibility: 'default', session_kind: 'session', title: 'Probe' });
  let frame = () => {};
  window.cc = {
    getChatStreamState: async () => ({ connected: true, sessions: [session(false)], events: [], drafts: {} }),
    promptList: async () => ({ ok: true, questions: [] }), onChatStreamFrame(fn) { frame = fn; }, onPtyData() {},
    requestStreamEvents: async () => ({ ok: true }), chatSpawnCatalog: async () => ({ ok: false }), getBuild: async () => null,
  };
  require('./fixtures/shared_chat_view.cjs').installSharedChatView(window);
  window.eval(chatCoreBundle);
  t.after(() => window.PentacleChatStore.dispose());
  window.Function('require', fs.readFileSync(entry, 'utf8'))(id => {
    if (id === '../web_cc') return { installWebCc() {} };
    if (id.startsWith('@xterm/')) return { Terminal: Term, FitAddon: Addon, Unicode11Addon: Addon, WebglAddon: Addon };
    return entryRequire(id);
  });
  const $ = css => window.document.querySelector(css);
  await flush();

  // Open the chat through a question's chat heading, then close that question again.
  const notice = state => ({ notification_id: 'open-notice', producer: 'agent_question.v1', state, title: 'Open', answer_to_stream_id: STREAM,
    question: { question_id: 'open', producer_stream_id: STREAM, spec_id: null, state, response_mode: 'single_choice', options: [{ label: 'Yes', value: 'yes' }] } });
  frame({ type: 'notification', notification: notice('open') });
  await flush();
  $('.questions-face .nq-back')?.click();
  $('[data-testid="next-question-row-open"]').click();
  $('[data-testid="next-question-heading-open"]').click();
  frame({ type: 'notification', notification: notice('closed') });
  await flush();

  const thread = $('.chat-card:not([hidden]) .thread-inner');
  assert.equal(thread.dataset.streamId, STREAM);
  const read = () => ({
    rows: thread.querySelectorAll('.slot-chat-row').length,
    headings: [...thread.querySelectorAll('.slot-chat-md-heading')].map(node => node.textContent),
    items: [...thread.querySelectorAll('.slot-chat-md-list li')].map(node => node.textContent),
    code: thread.querySelector('.slot-chat-md-code code')?.textContent,
    closing: thread.textContent.includes('A final paragraph.'),
  });
  const formatted = { rows: 1, headings: ['Summary fallback probe'], items: ['First item', 'Second item'],
    code: 'const first = 1;\n  const second = 2;', closing: true };
  const fallbacks = () => window.PentacleChatStore.selectSessionDetail(STREAM, { visibleCount: 'all' })
    .transcriptItems.filter(item => item.eventKey === 'uncorrelated_fallback').length;
  assert.equal(fallbacks(), 1);
  assert.deepEqual(read(), formatted, 'from the summary alone');

  const seen = [];
  const observer = new window.MutationObserver(() => seen.push(read()));
  observer.observe(thread, { childList: true, subtree: true, characterData: true });
  t.after(() => observer.disconnect());
  for (const working of [false, true, false, true, false]) {
    frame({ type: 'snapshot', sessions: [session(working)], events: fixture.events, drafts: {} });
    await flush();
    assert.equal(fallbacks(), 0);
    assert.deepEqual(read(), formatted, `from the transcript, working ${working}`);
  }
  for (const state of seen) assert.deepEqual(state, formatted, 'no state in between differs');
});
