// The real chat store and shared transcript renderer: what a voice message looks like once sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { ChatStoreController } from '../renderer/src/chat_store_controller';
import { renderStreamTranscript } from '../renderer/src/shared_transcript_view';

const flush = () => new Promise(resolve => setImmediate(resolve));
const streamId = 'fixture:voice';
const session = { stream_id: streamId, host: 'fixture', session_name: 'voice', provider: 'claude', online: true };
const chrome = { header: '#102a4a', accent: '#4da3ff', surface: '#0c1827', border: '#2f6ca5', title: 'fixture' };

function fixture(t: any) {
  const dom = new JSDOM('<div id="transcript"></div>', { pretendToBeVisual: true });
  const transcript = dom.window.document.querySelector('#transcript') as HTMLElement;
  const store = new ChatStoreController();
  const wires: any[] = [];
  store.applyFrame({ type: 'snapshot', sessions: [session], events: [] });
  store.setSendBridge(async args => { wires.push(args); return { ok: true }; });
  store.subscribe(() => renderStreamTranscript(streamId, transcript, { store: store as never, chrome }));
  t.after(() => dom.window.close());
  const rows = () => [...transcript.querySelectorAll('.slot-chat-row.is-user')];
  const captions = () => rows().map(row => row.querySelector('.slot-chat-voice-caption')?.textContent ?? null);
  return { store, transcript, wires, rows, captions };
}

function echo(overrides: Record<string, any> = {}) {
  return { daemon_seq: 10, host: 'fixture', provider: 'claude', session_id: 'voice', session_name: 'voice', stream_id: streamId,
    timestamp: new Date().toISOString(), kind: 'USER', text: 'Synthetic transcript', meta: { voice: { duration_s: 7.25 } }, ...overrides };
}

test('a voice message keeps its caption through send, receipt, echo and a fresh load of history', async t => {
  const u = fixture(t);
  const optimisticId = u.store.sendTurn(streamId, 'Synthetic transcript', [], { meta: { voice: { duration_s: 7.25 } } });
  await flush();
  assert.deepEqual(u.captions(), ['0:07']);
  const caption = u.transcript.querySelector('.slot-chat-voice-caption')!;
  assert.ok(caption.querySelector('svg'));
  assert.match(caption.getAttribute('aria-label') || '', /Transcribed from voice/);
  u.store.applyFrame({ type: 'send.result', request_id: u.wires[0].requestId, delivery: 'landed' });
  assert.deepEqual(u.captions(), ['0:07']);
  const event = echo({ optimistic_id: optimisticId, request_id: u.wires[0].requestId, message_id: 'voice-10' });
  u.store.applyFrame({ type: 'chat.event', event });
  assert.deepEqual(u.captions(), ['0:07']);
  assert.equal(u.store.getState().optimisticSends?.[optimisticId!], undefined);

  const reloaded = fixture(t);
  reloaded.store.applyFrame({ type: 'stream_events', stream_id: streamId, events: [JSON.parse(JSON.stringify(event))] });
  assert.deepEqual(reloaded.captions(), ['0:07']);
});

test('a voice message that failed to send keeps one captioned row through Retry', async t => {
  const u = fixture(t);
  let attempts = 0;
  u.store.setSendBridge(async args => { u.wires.push(args); return ++attempts === 1 ? { ok: false, error: 'backend_busy' } : { ok: true }; });
  const id = u.store.sendTurn(streamId, 'Say it again', [], { meta: { voice: { duration_s: 3.5 } } })!;
  await flush();
  assert.deepEqual(u.captions(), ['0:03']);
  assert.equal(u.store.retryOptimisticSend(id), true);
  await flush();
  assert.deepEqual(u.captions(), ['0:03']);
  assert.deepEqual(u.wires[1].meta, u.wires[0].meta);
});

test('only a message with a usable voice duration is captioned', t => {
  const u = fixture(t);
  const unusable = [undefined, null, { voice: {} }, { voice: { duration_s: '7' } }, { voice: { duration_s: -1 } }, { voice: { duration_s: Infinity } }];
  u.store.applyFrame({ type: 'stream_events', stream_id: streamId,
    events: [echo(), ...unusable.map((meta, index) => echo({ daemon_seq: 11 + index, message_id: `plain-${index}`, meta }))] });
  assert.deepEqual(u.captions(), ['0:07', ...unusable.map(() => null)]);
});

test('a spoken and a typed message with the same words keep their own captions whatever order they echo in', async t => {
  const u = fixture(t);
  const spoken = u.store.sendTurn(streamId, 'Same words', [], { meta: { voice: { duration_s: 9 } } });
  const typed = u.store.sendTurn(streamId, 'Same words');
  await flush();
  assert.deepEqual(u.captions(), ['0:09', null]);
  u.store.applyFrame({ type: 'chat.event', event: echo({ daemon_seq: 21, optimistic_id: typed, text: 'Same words', meta: undefined }) });
  u.store.applyFrame({ type: 'chat.event', event: echo({ daemon_seq: 20, optimistic_id: spoken, text: 'Same words', meta: { voice: { duration_s: 9 } } }) });
  assert.equal(u.rows().length, 2);
  const items = u.store.selectSessionDetail(streamId)!.transcriptItems as any[];
  assert.deepEqual(items.find(item => item.optimisticId === spoken).voice, { duration_s: 9 });
  assert.equal(items.find(item => item.optimisticId === typed).voice, undefined);
});
