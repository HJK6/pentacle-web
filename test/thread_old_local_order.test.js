'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withThreadSends } = require('../renderer/next/chat');

test('old retained send must be interleaved ahead of newer thread reply', () => {
  const recent = { kind: 'reply', text: 'Recent reply', happenedAt: '2026-12-23T00:41:22Z', identity: ['reply', 'new'] };
  const old = { local: true, text: 'Old photo', happenedAt: '2026-12-22T18:30:00Z', sendState: 'sending' };
  const sends = new Map([['old', old]]);
  const rows = withThreadSends([recent], sends);
  assert.deepEqual(rows.map(x => x.text), ['Old photo', 'Recent reply']);
});

test('retained sends preserve ledger ties, exact echo and untimed recovery', () => {
  const at = '2026-12-22T18:30:00Z';
  const first = { kind: 'reply', text: 'Ledger first', happenedAt: at, identity: ['reply', 'b'] };
  const second = { kind: 'input', requestId: 'echo', text: 'Ledger echo', happenedAt: at, identity: ['input', 'a'] };
  const sends = new Map([
    ['echo', { local: true, text: 'Local echo', happenedAt: '2026-12-22T18:00:00Z', sendState: 'sending' }],
    ['known', { local: true, text: 'Known send', happenedAt: at, sendState: 'sending' }],
    ['legacy', { local: true, text: 'Untimed recovery', sendState: 'sending' }],
    ['offpage', { local: false, text: 'Off-page saved', happenedAt: at, receiptCaption: 'sent' }],
  ]);
  const rows = withThreadSends([first, second], sends);
  assert.deepEqual(rows.map(row => row.text), ['Ledger first', 'Ledger echo', 'Known send', 'Untimed recovery']);
  assert.deepEqual(rows[1].identity, second.identity);
  assert.deepEqual(rows[1].chatIdentity, ['outgoing', 'echo']);
  assert.equal(rows[1].happenedAt, at);
  assert.deepEqual(rows[2].identity, ['outgoing', 'known']);
});


test('confirmed projection is last without a device timestamp until a later latest read', () => {
  const recent = { kind: 'reply', text: 'Recent reply', happenedAt: '2026-12-23T00:41:22Z', identity: ['reply', 'new'] };
  for (const happenedAt of ['2026-12-22T18:30:00Z', '2026-12-23T00:43:00Z']) {
    const sends = new Map([['old', { local: true, happenedAt, confirmedAfter: 3, receiptCaption: 'sent', text: 'Confirmed send' }]]);
    for (const acceptedLatest of [2, 3]) {
      const rows = withThreadSends([recent], sends, acceptedLatest);
      assert.deepEqual(rows.map(row => row.text), ['Recent reply', 'Confirmed send']);
      assert.equal(rows[1].happenedAt, undefined);
    }
    assert.deepEqual(withThreadSends([recent], sends, 4), [recent]);
    const echo = { kind: 'input', identity: ['input', 'saved'], requestId: 'old', text: 'Confirmed send', happenedAt: '2026-12-23T00:38:00Z' };
    const rows = withThreadSends([echo, recent], sends, 4);
    assert.deepEqual(rows.map(row => row.text), ['Confirmed send', 'Recent reply']);
    assert.deepEqual(rows[0].chatIdentity, ['outgoing', 'old']);
    assert.equal(rows[0].happenedAt, echo.happenedAt);
  }
});

test('an own thread message goes to the end from a place further up, a kept older one does not', t => {
  const { JSDOM } = require('jsdom');
  const { createChatWindow, mountChat } = require('../renderer/next/chat');
  const { installSharedChatView } = require('./fixtures/shared_chat_view.cjs');
  const dom = new JSDOM('<main><section><div></div></section></main>', { pretendToBeVisual: true, runScripts: 'outside-only' }), env = dom.window;
  installSharedChatView(env);
  const host = env.document.querySelector('section > div'), scroller = host.parentElement;
  let top = 0;
  const box = (y, height) => ({ top: y, bottom: y + height, height, width: 300, left: 0, right: 300 });
  const rows = () => [...host.querySelectorAll('[data-transcript-key]')], end = () => rows().length * 100 - 400;
  Object.defineProperties(scroller, { clientHeight: { get: () => 400 }, scrollHeight: { get: () => rows().length * 100 },
    scrollTop: { get: () => top, set: value => { top = Math.max(0, Math.min(value, end())); } } });
  env.Element.prototype.getBoundingClientRect = function () {
    const index = rows().indexOf(this);
    return this === scroller ? box(0, 400) : index < 0 ? box(0, 0) : box(index * 100 - top, 100);
  };
  const scroll = createChatWindow({ source: {}, actions: { cc: {} }, extras: {}, env }).attachTranscriptScroll(host, undefined, { counted: true });
  const chat = mountChat(host); chat.setScroll(scroll);
  t.after(() => { chat.destroy(); env.close(); });
  const history = Array.from({ length: 20 }, (_, n) => ({ kind: n % 2 ? 'reply' : 'input', text: 'Entry ' + n, fullText: true,
    happenedAt: new Date(Date.UTC(2026, 11, 20, 3, n)).toISOString(), identity: ['row', String(n)] }));
  const turn = (text, happenedAt) => ({ local: true, text, happenedAt, sendState: 'sending' });
  const up = () => { scroller.scrollTop = 300; scroller.dispatchEvent(new env.Event('scroll')); };

  chat.ledger({ history }); up();
  const kept = ['kept', turn('Kept from before', '2026-12-20T02:00:00Z')];
  chat.ledger({ history, sends: new Map([kept]) });
  assert.notEqual(top, end(), 'a message of an earlier visit does not move the reader');
  const sends = new Map([kept, ['own', turn('Own message', new Date().toISOString())]]);
  chat.ledger({ history, sends });
  assert.equal(top, end(), 'the own message is in view');
  up(); chat.ledger({ history, sends: new Map(sends) });
  assert.notEqual(top, end(), 'the reader who moves up again is left there');
});
