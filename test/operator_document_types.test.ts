import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { ChatStoreController } from '../renderer/src/chat_store_controller';
import { renderStreamTranscript } from '../renderer/src/shared_transcript_view';
import { createFileDownloads } from '../renderer/file_downloads';

// Wave 2 operator documents: the thirteen attachable extensions and the MIME the
// daemon picks for each. Images keep today's picture view. Every document type,
// the three text types included, is a named download of its exact bytes served
// as application/octet-stream and is never rendered inline.
const TYPES: Array<[string, string]> = [
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['pdf', 'application/pdf'], ['zip', 'application/zip'], ['3mf', 'model/3mf'], ['stl', 'model/stl'],
  ['step', 'model/step'], ['stp', 'model/step'], ['scad', 'application/x-openscad'],
  ['txt', 'text/plain'], ['csv', 'text/csv'], ['md', 'text/markdown'],
];

const stream = 'fixture:operator-documents';

function render(event: any) {
  const controller = new ChatStoreController();
  controller.applyFrame({ type: 'snapshot', events: [], sessions: [{ stream_id: stream, host: 'fixture', session_name: 'operator-documents', provider: 'claude', online: true }], drafts: {} } as any);
  controller.applyFrame({ type: 'chat.event', event } as any);
  const detail = controller.selectSessionDetail(stream, { includeTools: true, includeSystem: true, visibleCount: 120, includeDraft: false });
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>');
  const root = dom.window.document.getElementById('root')!;
  renderStreamTranscript(stream, root as any, { store: { selectSessionDetail: () => detail } as any });
  return root;
}

function userEvent(attachment: Record<string, unknown>) {
  return {
    stream_id: stream, host: 'fixture', session_name: 'operator-documents', provider: 'claude',
    daemon_seq: 3, kind: 'USER', text: 'see attached', timestamp: '2026-12-23T10:00:00Z',
    attachments: [attachment],
  };
}

test('the type table has thirteen extensions, three of them images', () => {
  assert.equal(TYPES.length, 13);
  assert.equal(TYPES.filter(([, mime]) => mime.startsWith('image/')).length, 3);
});

for (const [extension, mime] of TYPES) {
  const content = Buffer.from(`made-up ${extension} body\n`);
  const key = createHash('sha256').update(content).digest('hex');
  const filename = `fixture_notes.${extension}`;
  if (mime.startsWith('image/')) {
    test(`.${extension} (${mime}) keeps the picture view and is not a download`, () => {
      const root = render(userEvent({ key, mime, width: 4, height: 4, bytes: content.length }));
      assert.equal(root.querySelectorAll('.slot-chat-media-button img').length, 1);
      assert.equal(root.querySelectorAll('.slot-chat-file-download').length, 0);
    });
    continue;
  }
  test(`.${extension} (${mime}) on the operator's row is a named download of its exact bytes, never inline`, async () => {
    const root = render(userEvent({ key, mime, filename, size: content.length, upload_id: 'upload-fixture-1' }));
    const anchor = root.querySelector<HTMLAnchorElement>('a.slot-chat-file-download');
    assert.ok(anchor, `${mime} renders a download link`);
    assert.equal(anchor!.getAttribute('download'), filename);
    assert.equal(anchor!.getAttribute('href'), null);
    assert.equal(root.querySelectorAll('img,iframe,object,embed,pre,code,table').length, 0);
    assert.doesNotMatch(root.textContent || '', /made-up/);
    assert.doesNotMatch(root.textContent || '', /unavailable preview/);
    const created: any[] = [];
    const hydrator = createFileDownloads({
      fetchBlob: async (requested: string) => {
        assert.equal(requested, key);
        return { ok: true, content_b64: content.toString('base64') };
      },
      cryptoApi: webcrypto,
      urlApi: { createObjectURL: (blob: any) => { created.push(blob); return 'blob:fixture-1'; }, revokeObjectURL: () => {} },
    });
    await hydrator.hydrate(root);
    assert.equal(anchor!.dataset.fileState, 'ready');
    assert.equal(anchor!.getAttribute('href'), 'blob:fixture-1');
    assert.equal(created.length, 1);
    assert.equal(created[0].type, 'application/octet-stream');
    assert.deepEqual(Buffer.from(await created[0].arrayBuffer()), content);
    assert.doesNotMatch(root.textContent || '', /made-up/);
    hydrator.dispose();
  });
}
