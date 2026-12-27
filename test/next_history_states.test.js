'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, chat, settle } = require('./helpers/next_real_shell');
const { hasRows } = require('../renderer/next/chat_history');

const ANSWERS = '<details class="slot-chat-v3-answers"><summary>You answered 2 questions</summary></details>';
const answered = count => Array.from({ length: count }, (_, i) => ({ id: `answer-${i}`, eventCase: 'agent-question-answer' }));

// One chat whose retained rows the test decides; history timers are held.
function open(t, { rows, reply }) {
  const held = { rows, delays: [], timers: [], reads: 0 };
  const app = openApp(t, {
    sessions: [assistant, chat('a')],
    cc: { requestStreamEvents: async args => {
      if (args.streamId !== 'fixture:a') return { ok: true, complete: true, received: 0 };
      held.reads++;
      return reply;
    } },
    configure(window) {
      const select = window.PentacleChatStore.selectSessionDetail.bind(window.PentacleChatStore);
      window.PentacleChatStore.selectSessionDetail = (id, options) => id === 'fixture:a'
        ? { transcriptItems: held.rows, remainingCount: 0 } : select(id, options);
      window.PentacleChatView = { ...window.PentacleChatView,
        renderTranscriptTimelineHtml: detail => detail?.transcriptItems?.some(row => row.id === 'message')
          ? '<p class="slot-chat-row">Cached message</p>' : detail?.transcriptItems?.length ? ANSWERS : '',
        replaceTranscriptHtml: (host, html) => { host.innerHTML = html; } };
      const real = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...rest) => {
        if (![1000, 2000, 4000, 8000, 16000].includes(ms)) return real(fn, ms, ...rest);
        held.delays.push(ms);
        held.timers.push(fn);
        return 0;
      };
    },
  });
  held.app = app;
  held.note = () => app.$('[data-pane=chat] .next-history-note');
  held.text = () => app.$('[data-pane=chat] .thread-inner').textContent;
  held.retryAll = async () => {
    while (held.timers.length) { held.timers.shift()(); await settle(); }
  };
  return held;
}

test('answered questions without message history say loading, then offer a Retry that reads again', async t => {
  const h = open(t, { rows: answered(1), reply: { ok: true, received: 0 } });
  await settle(); h.app.open('fixture:a'); await settle();
  assert.equal(h.note().textContent, 'Loading messages…');
  assert.ok(h.note().compareDocumentPosition(h.app.$('.slot-chat-v3-answers')) & h.app.window.Node.DOCUMENT_POSITION_FOLLOWING,
    'the status line sits above the answered questions');
  await h.retryAll();
  assert.deepEqual(h.delays, [1000, 2000, 4000, 8000, 16000]);
  assert.equal(h.reads, 6);
  assert.match(h.note().textContent, /^No messages yet\./);
  h.app.$('[data-pane=chat] .next-history-retry').click();
  await settle();
  assert.equal(h.reads, 7);
  h.rows = [{ id: 'message' }];
  h.app.store.notifyListeners(); await settle();
  assert.match(h.text(), /Cached message/);
  assert.equal(h.note(), null, 'the status line leaves once messages show');
});

test('a read that keeps failing leaves cached messages up under an error with Retry', async t => {
  const h = open(t, { rows: [{ id: 'message' }], reply: { ok: false, error: 'busy' } });
  await settle(); h.app.open('fixture:a'); await settle();
  await h.retryAll();
  assert.equal(h.reads, 6);
  assert.match(h.note().textContent, /^Messages could not be loaded\./);
  assert.match(h.text(), /Cached message/);
  h.app.$('[data-pane=chat] .next-history-retry').click();
  await settle();
  assert.equal(h.reads, 7);
});

test('answered questions hidden above the visible window are still not message history', () => {
  const visible = { transcriptItems: answered(120), remainingCount: 120 };
  assert.equal(hasRows(visible, () => ({ transcriptItems: answered(240) })), false);
});
