import assert from 'node:assert/strict';
import test from 'node:test';
import { ChatStoreController } from '../renderer/src/chat_store_controller';

const CHAT = 'fixture:cursor-chat';
const PLAN = 'Cursor plan: Free. Cursor does not report how much allowance is left.';
const row = (daemon_seq: number, kind: string, text: string, raw = {}, timed = true) => ({
  stream_id: CHAT, host: 'fixture', session_name: 'cursor-chat', session_id: 'cursor-session', provider: 'cursor',
  daemon_seq, kind, text, message_id: `m-${daemon_seq}`, timestamp: timed ? `2026-01-01T01:00:0${daemon_seq}.000Z` : '',
  raw: { source: 'structured', transport: 'cursor-stream-json', provider: 'cursor', ...raw } });
function open(events: object[]) {
  const store = new ChatStoreController();
  store.setSendBridge(() => new Promise(() => {}));
  store.applyFrame({ type: 'snapshot', events, drafts: {}, sessions: [{ stream_id: CHAT, host: 'fixture', session_name: 'cursor-chat',
    status: 'open', working: false, online: true, provider: 'cursor', session_kind: 'ordinary' }] });
  return store;
}
const shown = (store: ChatStoreController) => store.selectSessionDetail(CHAT, { includeDraft: false })!.transcriptItems;

test('a Cursor chat shows its plan and how a turn ended', t => {
  const store = open([row(1, 'SYSTEM', PLAN, { subtype: 'cursor_plan' }), row(2, 'USER', 'ask'),
    row(3, 'SYSTEM', 'Cursor turn failed', { subtype: 'turn_failed' })]);
  t.after(() => store.dispose());
  assert.deepEqual(shown(store).map(item => item.text), [PLAN, 'ask', 'Cursor turn failed']);
});

test('a new message stays below older Cursor messages, timed or not, before it is confirmed', t => {
  for (const timed of [true, false]) {
    const store = open([row(1, 'USER', 'ask', {}, timed), row(2, 'ASSIST_TEXT', 'answer', {}, timed)]);
    t.after(() => store.dispose());
    store.sendTurn(CHAT, 'the new one');
    assert.deepEqual(shown(store).map(item => item.text), ['ask', 'answer', 'the new one'], `timed ${timed}`);
    assert.ok(shown(store).at(-1)!.sendState, 'not confirmed yet');
  }
});
