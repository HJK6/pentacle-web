import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { ChatStoreController } from '../renderer/src/chat_store_controller';
import * as chatView from '../renderer/src/shared_transcript_view';
const { createChatWindow, chatFor } = require('../renderer/next/chat');

test('mounted chat shows known completed times from history and live events without terminal noise', t => {
  const dom = new JSDOM('<section><div id="chat"></div></section>', { pretendToBeVisual: true });
  const env = dom.window as any;
  env.PentacleChatView = chatView;
  const element = env.document.querySelector('#chat');
  const store = new ChatStoreController();
  const chat = createChatWindow({ env, actions: { cc: {} }, extras: { laneTargets: () => [], paintMedia() {} },
    source: { store, layingOut: () => false, context: () => ({}),
      historyReads: { status: () => ({}), hasOlder: () => false, loadingOlder: () => false, canFill: () => false } } });
  t.after(() => { chatFor(element).destroy(); env.close(); });
  const stream_id = 'fixture:chat';
  const session = { stream_id, host: 'fixture', session_name: 'chat', provider: 'claude', status: 'open', working: false };
  const row = (daemon_seq: number, kind: string, text: string, raw = {}) =>
    ({ ...session, daemon_seq, timestamp: '2026-12-29T10:00:00Z', kind, text, raw });
  const cursor = { source: 'structured', transport: 'cursor-stream-json', subtype: 'turn-summary' };
  const claude = { source: 'structured', transport: 'claude-jsonl', subtype: 'turn-summary', duration_ms: 65000 };
  store.applyFrame({ type: 'snapshot', sessions: [session], events: [] });
  store.applyFrame({ type: 'stream_events', stream_id, events: [
    row(1, 'ASSIST_TEXT', 'Saved result\nWorked for 71s'),
    row(2, 'SYSTEM', 'Worked for 1m 5s · 3 msgs', { ...claude, message_count: 3 }),
    row(3, 'SYSTEM', 'Worked for 1m 5s', { ...claude, message_count: 0 }),
    row(4, 'ASSIST', '────── Worked for 72s ──────'),
    { ...row(5, 'SYSTEM', 'Turn finished', cursor), timestamp: '2026-12-29T10:10:00Z' },
  ] });
  const times = () => [...element.querySelectorAll('[role="separator"]')].map(node => node.textContent);
  chat.paintTranscript(element, stream_id);
  assert.match(element.textContent, /Saved result/);
  assert.doesNotMatch(element.textContent, /71s|72s|Turn finished/);
  assert.doesNotMatch(element.textContent, /· \d+ msgs/);
  assert.deepEqual(times(), ['Worked for 1m 5s', 'Worked for 1m 5s']);
  store.applyFrame({ type: 'chat.event', event: row(6, 'SYSTEM', 'Worked for 8s', cursor) });
  chat.paintTranscript(element, stream_id);
  assert.doesNotMatch(element.textContent, /· \d+ msgs/);
  assert.deepEqual(times(), ['Worked for 1m 5s', 'Worked for 1m 5s', 'Worked for 8s']);
  assert.doesNotMatch(element.textContent, /71s|72s|Turn finished/);
});
