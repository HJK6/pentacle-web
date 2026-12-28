import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { ChatStoreController } from '../renderer/src/chat_store_controller';
import { renderStreamTranscript } from '../renderer/src/shared_transcript_view';

// The operator's own row names each document while the send is pending (from
// the composer's descriptor) and after the daemon's echo (from the daemon's
// record), as one row with no second bubble.
const stream = 'fixture:documents';
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const caption = 'please review';
const documents = [
  { key: 'b'.repeat(64), upload_id: 'upload-fixture-1', mime: 'application/pdf', filename: 'Fixture_plan.pdf', size: 17 },
  { key: 'c'.repeat(64), upload_id: 'upload-fixture-2', mime: 'text/csv', filename: 'parts_list.csv', size: 21 },
];

function setup() {
  const store = new ChatStoreController();
  store.applyFrame({ type: 'snapshot', events: [], sessions: [{
    stream_id: stream, host: 'fixture', provider: 'claude', session_name: 'documents',
    last_text: '', last_kind: '', last_event_at: '2026-12-23T10:00:00.000Z', online: true, pending: false, working: false,
  }] } as any);
  const sent: any[] = [];
  store.setSendBridge((payload: any) => { sent.push(payload); return new Promise(() => {}); });
  return { store, sent };
}

function render(store: ChatStoreController) {
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>');
  const root = dom.window.document.getElementById('root')!;
  renderStreamTranscript(stream, root as any, { store: store as any });
  return root;
}

function assertNamedRow(root: HTMLElement, stage: string) {
  const rows = root.querySelectorAll('.is-user');
  assert.equal(rows.length, 1, `${stage}: one operator row`);
  const links = [...root.querySelectorAll<HTMLAnchorElement>('a.slot-chat-file-download')];
  assert.deepEqual(links.map(link => link.getAttribute('download')), documents.map(item => item.filename), stage);
  assert.deepEqual(links.map(link => link.dataset.attachmentMime), documents.map(item => item.mime), stage);
  assert.doesNotMatch(root.textContent || '', /unavailable preview|Unsupported attachment/, stage);
}

test('the operator row shows each document by name before and after the daemon echo', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-23T10:00:00.000Z'));
  const x = setup();
  t.after(() => x.store.dispose());
  const id = x.store.sendTurn(stream, caption, documents);
  await flush();
  assert.ok(id);
  assert.deepEqual(x.sent[0].attachments, documents, 'the descriptors reach the send bridge unchanged');
  assertNamedRow(render(x.store), 'pending');

  x.store.applyFrame({ type: 'chat.event', event: {
    stream_id: stream, host: 'fixture', provider: 'claude', session_name: 'documents', daemon_seq: 9,
    kind: 'USER', text: caption, timestamp: '2026-12-23T10:00:01.000Z', optimistic_id: id,
    attachments: documents.map(item => ({ ...item })),
  } } as any);
  assert.equal(x.store.getState().optimisticSends?.[id], undefined, 'the echo settles the send');
  assertNamedRow(render(x.store), 'echoed');
});
