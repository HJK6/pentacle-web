'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
test('native-to-ledger anchor maps the exact source identity, never matching by text', () => {
  const { ledgerPosition } = require('../renderer/next/thread_switch_anchor');
  const anchor = { stream: 'host:chat', top: 120, offset: 17,
    item: { id: 'native-row', isUser: false, kind: 'ASSIST_TEXT', daemonSeq: 42, text: 'Same words' } };
  const rows = [
    { kind: 'reply', subjectKind: 'direct_reply', subjectStream: 'host:chat', subjectId: '41', identity: ['direct_reply', 'host:chat', '41'], text: 'Same words' },
    { kind: 'reply', subjectKind: 'direct_reply', subjectStream: 'host:chat', subjectId: '42', identity: ['direct_reply', 'host:chat', '42'], text: 'Same words' },
  ];
  const position = ledgerPosition(rows, anchor);
  assert.equal(position.key, JSON.stringify(['', JSON.stringify(rows[1].identity)]));
  assert.equal(position.offset, 17);
  assert.equal(ledgerPosition(rows.slice(0, 1), anchor), null);
  assert.equal(ledgerPosition([...rows, rows[1]], anchor), null);
  assert.equal(ledgerPosition(rows, position), position);
  for (const invalid of [{ sourceMissing: true }, { local: true }]) {
    const missing = [{ ...rows[1], ...invalid }];
    assert.equal(ledgerPosition(missing, anchor), null);
    assert.equal(ledgerPosition(missing, position), null);
  }
  assert.equal(ledgerPosition(rows, { ...anchor, stream: 'another' }), null);
  assert.deepEqual(ledgerPosition([], { pinned: true }), { pinned: true });
});

test('a pinned thread stays at the bottom when the composer returns before the resize callback', () => {
  const { JSDOM } = require('jsdom');
  const { createChatWindow } = require('../renderer/next/chat');
  const dom = new JSDOM('<main><section><div></div></section></main>');
  const scroller = dom.window.document.querySelector('section');
  let height = 373;
  Object.defineProperties(scroller, { clientHeight: { get: () => height }, scrollHeight: { value: 1134 } });
  const chat = createChatWindow({ source: {}, actions: { cc: {} }, extras: {}, env: dom.window });
  const scroll = chat.attachTranscriptScroll(scroller.firstChild, undefined, { counted: true });
  try {
    scroller.scrollTop = 761;
    scroll.sync(true, 0);
    height = 275;
    assert.equal(scroll.atLatest(), true, 'the viewport shrank without a reader scroll');
    const { mountChat } = require('../renderer/next/chat');
    const mounted = mountChat(scroller.firstChild);
    const row = dom.window.document.createElement('article');
    row.dataset.transcriptKey = 'anchor';
    row.getBoundingClientRect = () => ({ top: 0, bottom: 50 });
    scroller.firstChild.append(row);
    mounted.updateSummary(null);
    assert.equal(scroller.scrollTop, 859, 'a status repaint during resize must follow the bottom');
    mounted.destroy();
    scroller.scrollTop = 610;
    assert.equal(scroll.atLatest(), false, 'honor a reader who already moved up');
    scroll.sync(false, 0);
    height = 180;
    assert.equal(scroll.atLatest(), false, 'an earlier reading position stays put');
  } finally { scroll.dispose(); dom.window.close(); }
});
