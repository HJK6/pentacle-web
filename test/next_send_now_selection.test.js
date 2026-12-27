'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, settle } = require('./helpers/next_real_shell');

for (const allowed of [false, true]) {
  test(`a row painted after a selection is released ${allowed ? 'offers' : 'does not offer'} Send now`, async t => {
    let html = '<p>Selected words</p>';
    const app = openApp(t, { configure(window) {
      window.PentacleChatStore.canSendQueuedNow = () => allowed;
      window.PentacleChatStore.selectSessionDetail = () => ({ transcriptItems: [{ id: 'message' }], remainingCount: 0 });
      window.PentacleChatView = { ...window.PentacleChatView, renderTranscriptTimelineHtml: () => html,
        replaceTranscriptHtml: (host, next) => { host.innerHTML = next; } };
    } });
    await settle(); app.open('fixture:a'); await settle();
    const thread = () => app.$('[data-pane=chat] .thread-inner');
    const button = () => thread().querySelector('.slot-chat-send-now');
    const selection = app.window.getSelection();
    selection.selectAllChildren(thread().querySelector('p'));
    html = '<div class="slot-chat-send-status is-queued">Queued<button class="slot-chat-send-now" '
      + 'data-stream-id="fixture:a" data-optimistic-id="row-1">Send now</button></div>';
    app.store.notifyListeners(); await settle();
    assert.equal(thread().textContent, 'Selected words', 'a selection holds the transcript still');
    selection.removeAllRanges();
    app.window.document.dispatchEvent(new app.window.Event('selectionchange'));
    await settle();
    assert.match(thread().textContent, /Queued/);
    assert.equal(!!button(), allowed);
  });
}
