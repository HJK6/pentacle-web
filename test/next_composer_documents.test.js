'use strict';

// Wave 2 operator documents in the Web composer: offered only while the current
// daemon connection shows operator_documents_v1, typed by extension, shown as a
// file chip without a picture decode, uploaded as a managed upload with its
// purpose and name, and never offered by the thread composer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountComposer } = require('../renderer/next/composer');
const { createOperatorDocumentsAbility } = require('../renderer/next/composer_documents');
const { createAccountDrafts } = require('../renderer/next/draft_records');

const flush = () => new Promise(resolve => setImmediate(resolve));
const IMAGE_ACCEPT = 'image/jpeg,image/png';
const DOCUMENT_EXTENSIONS = ['.pdf', '.zip', '.3mf', '.stl', '.step', '.stp', '.scad', '.txt', '.csv', '.md'];

function ability(present = true) {
  const tracker = createOperatorDocumentsAbility();
  if (present) tracker.frame({ type: 'snapshot', connected: true, capabilities: { operator_documents_v1: true } });
  return tracker;
}

function fixture(t, { documents = ability(), upload, scoped = false, registered, replyTarget, drafts = new Map() } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="host"></div><div id="thread"></div></body>');
  const document = dom.window.document;
  const calls = [];
  const urls = [];
  let images = 0;
  const env = {
    isSecureContext: true,
    navigator: { mediaDevices: { getUserMedia: async () => ({}) } },
    performance: { now: () => 0 },
    crypto: { randomUUID: () => `fixture-${calls.length}-${urls.length}` },
    FileReader: dom.window.FileReader,
    Image: class FakeImage {
      constructor() { images++; }
      naturalWidth = 16;
      naturalHeight = 12;
      set src(_value) { queueMicrotask(() => this.onload()); }
    },
    URL: { createObjectURL() { const url = `blob:fixture-${urls.length + 1}`; urls.push(url); return url; }, revokeObjectURL() {} },
    PentacleChatCore: { MAX_CHAT_ATTACHMENTS: 5 },
    setInterval() { return 1; },
    clearInterval() {},
  };
  const chatStore = {
    getState: () => ({ sessions: [{ stream_id: 'fixture:chat', session_kind: 'agent' }] }),
    sendTurn(...args) { calls.push({ type: 'sendTurn', args }); return `optimistic-${calls.length}`; },
  };
  let uploads = 0;
  const cc = {
    async chatUploadBlob(payload) {
      calls.push({ type: 'chatUploadBlob', payload });
      uploads++;
      if (upload) return upload(payload, uploads);
      if (!payload.purpose) return { ok: true, blob_sha: 'a'.repeat(64) };
      const extension = payload.filename.split('.').pop();
      return { ok: true, blob_sha: String(uploads).repeat(64).slice(0, 64), size_bytes: payload.sizeHintBytes,
        upload_id: `upload-fixture-${uploads}`, bytes: payload.sizeHintBytes,
        media_type: { pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain' }[extension] || 'application/zip',
        filename: payload.filename.replace(/ /g, '_') };
    },
  };
  const options = { host: document.querySelector('#host'), transcript: document.querySelector('#thread'),
    streamId: 'fixture:chat', drafts, cc, chatStore, env, recorder: { setInterruptionHandler() {} },
    operatorDocuments: documents, registered, replyTarget };
  if (scoped) {
    Object.assign(options, { streamId: 'thread:fixture', submitText: async () => true,
      submitMedia: async (_text, media, _x, onSaved) => { calls.push({ type: 'submitMedia', media }); onSaved?.(); return true; } });
  }
  let controller = mountComposer(options);
  t.after(async () => { await controller.dispose(); dom.window.close(); });
  return {
    dom, document, calls, urls, documents,
    get fileInput() { return document.querySelector('[data-next-file-input]'); },
    async remount() { await controller.dispose(); controller = mountComposer(options); },
    write(value) { this.input.value = value; this.input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); },
    get images() { return images; },
    get input() { return document.querySelector('[data-next-message]'); },
    get send() { return document.querySelector('[data-next-send]'); },
    get error() { return document.querySelector('.next-composer-error').textContent; },
    chips: () => [...document.querySelectorAll('.next-composer-attachment')],
    file: (parts, name, type = '') => new dom.window.File(parts, name, { type }),
    async select(...files) {
      const { fileInput } = this;
      Object.defineProperty(fileInput, 'files', { configurable: true, value: files });
      fileInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      for (let index = 0; index < 6; index++) await flush();
    },
  };
}

async function waitFor(predicate, description) {
  for (let index = 0; index < 80; index++) {
    if (predicate()) return;
    await flush();
  }
  assert.fail(`Timed out waiting for ${description}`);
}

test('the picker lists the ten document extensions only while the ability is present', async t => {
  const without = fixture(t, { documents: ability(false) });
  assert.equal(without.fileInput.accept, IMAGE_ACCEPT);
  const tracker = ability(false);
  const u = fixture(t, { documents: tracker });
  assert.equal(u.fileInput.accept, IMAGE_ACCEPT);
  tracker.frame({ type: 'snapshot', connected: true, capabilities: { operator_documents_v1: true } });
  assert.deepEqual(u.fileInput.accept.split(','), [...IMAGE_ACCEPT.split(','), ...DOCUMENT_EXTENSIONS]);
  tracker.frame({ connected: false, error: 'Stream disconnected' });
  assert.equal(u.fileInput.accept, IMAGE_ACCEPT, 'a disconnect forgets the ability');
});

test('the ability comes only from the current connection’s snapshot', () => {
  const tracker = createOperatorDocumentsAbility();
  assert.equal(tracker.present(), false);
  tracker.frame({ type: 'snapshot', connected: false, capabilities: { operator_documents_v1: true } });
  assert.equal(tracker.present(), false, 'a stale snapshot does not offer documents');
  tracker.frame({ type: 'snapshot', connected: true, capabilities: { operator_documents_v1: true } });
  assert.equal(tracker.present(), true);
  tracker.frame({ type: 'chat.event', event: { kind: 'USER' } });
  assert.equal(tracker.present(), true);
  tracker.frame({ type: 'ready', connected: true, snapshot: false });
  assert.equal(tracker.present(), false, 'a reconnect without a snapshot does not restore it');
  tracker.frame({ type: 'snapshot', connected: true, capabilities: { operator_documents_v1: true } });
  tracker.disconnected();
  assert.equal(tracker.present(), false);
  tracker.frame({ type: 'snapshot', connected: true, capabilities: { outbound_commit_v1: true } });
  assert.equal(tracker.present(), false, 'a daemon without the ability offers none');
});

test('the host’s capability frame only ever withdraws the ability', () => {
  const tracker = createOperatorDocumentsAbility();
  tracker.frame({ type: '__capabilities', capabilities: { operator_documents_v1: true } });
  assert.equal(tracker.present(), false, 'only a connected snapshot grants it');
  tracker.frame({ type: 'snapshot', connected: true, capabilities: { operator_documents_v1: true } });
  tracker.frame({ type: '__capabilities', capabilities: { outbound_commit_v1: true } });
  assert.equal(tracker.present(), false, 'a capability frame without it withdraws it at once');
});

test('a document shows as a file chip with its name and size, with no picture decode', async t => {
  const u = fixture(t);
  await u.select(u.file(['made-up plan body'], 'Fixture plan.pdf', 'application/pdf'));
  await waitFor(() => u.chips().length === 1, 'the document chip');
  const chip = u.chips()[0];
  assert.equal(chip.dataset.attachmentKind, 'document');
  assert.equal(chip.dataset.attachmentMime, 'application/pdf');
  assert.equal(chip.querySelector('img'), null);
  assert.ok(chip.querySelector('.next-composer-attachment-file svg'), 'a file icon');
  assert.equal(chip.querySelector('.next-composer-attachment-name').textContent, 'Fixture plan.pdf');
  assert.equal(chip.querySelector('.next-composer-attachment-size').textContent, '17 B');
  assert.ok(chip.querySelector('[data-next-remove-attachment]'));
  assert.equal(u.images, 0, 'no Image decode');
  assert.equal(u.urls.length, 0, 'no preview URL');
  assert.equal(u.send.hidden, false);
  chip.querySelector('[data-next-remove-attachment]').click();
  assert.equal(u.chips().length, 0);
});

test('the type comes from the extension when the browser reports none', async t => {
  const u = fixture(t);
  await u.select(u.file(['part,count\nbolt,4\n'], 'parts list.csv'), u.file(['# notes\n'], 'notes.MD'), u.file(['solid x\n'], 'bracket.stp', 'application/octet-stream'));
  await waitFor(() => u.chips().length === 3, 'three document chips');
  assert.deepEqual(u.chips().map(chip => chip.dataset.attachmentMime), ['text/csv', 'text/markdown', 'model/step']);
  assert.equal(u.error, '');
});

test('a picked document reported as an image takes the document path, typed by its extension', async t => {
  const u = fixture(t);
  await u.select(u.file(['made-up plan body'], 'plan.pdf', 'image/png'));
  await waitFor(() => u.chips().length === 1, 'the document chip');
  const chip = u.chips()[0];
  assert.equal(chip.dataset.attachmentKind, 'document');
  assert.equal(chip.dataset.attachmentMime, 'application/pdf');
  assert.equal(chip.querySelector('img'), null);
  assert.equal(u.images, 0, 'no Image decode');
  assert.equal(u.urls.length, 0, 'no preview URL');
  assert.equal(u.error, '');
  u.send.click();
  await waitFor(() => u.calls.some(call => call.type === 'sendTurn'), 'the document send');
  const uploads = u.calls.filter(call => call.type === 'chatUploadBlob').map(call => call.payload);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].purpose, 'chat_attachment');
  assert.equal(uploads[0].filename, 'plan.pdf');
  assert.deepEqual(u.calls.find(call => call.type === 'sendTurn').args[2], [{ key: '1'.repeat(64),
    upload_id: 'upload-fixture-1', mime: 'application/pdf', filename: 'plan.pdf', size: 17 }]);
});

test('JPEG and PNG picks keep the image path, and a PNG reported as a document is never a document', async t => {
  const u = fixture(t);
  await u.select(u.file([new Uint8Array([1, 2, 3, 4])], 'scan.png', 'application/pdf'));
  assert.equal(u.error, 'This file type cannot be attached.');
  assert.equal(u.chips().length, 0);
  assert.equal(u.images, 0);
  await u.select(u.file([new Uint8Array([1, 2, 3, 4])], 'photo.jpg', 'image/jpeg'), u.file([new Uint8Array([5, 6, 7, 8])], 'shot.png', 'image/png'));
  await waitFor(() => u.chips().length === 2, 'two image chips');
  assert.ok(u.chips().every(chip => chip.dataset.attachmentKind === undefined && chip.querySelector('img')));
  assert.equal(u.images, 2, 'each image is decoded');
  assert.equal(u.urls.length, 2, 'each image has a preview URL');
  u.send.click();
  await waitFor(() => u.calls.some(call => call.type === 'sendTurn'), 'the image send');
  const uploads = u.calls.filter(call => call.type === 'chatUploadBlob').map(call => call.payload);
  assert.equal(uploads.length, 2);
  assert.ok(uploads.every(payload => Object.keys(payload).sort().join() === 'dataBase64,sizeHintBytes'), 'the image uploads are unchanged');
  assert.deepEqual(u.calls.find(call => call.type === 'sendTurn').args[2].map(item => item.mime), ['image/jpeg', 'image/png']);
});

test('each refusal has its own message', async t => {
  const u = fixture(t);
  await u.select({ name: 'setup.exe', size: 10, type: 'application/x-msdownload' });
  assert.equal(u.error, 'This file type cannot be attached.');
  await u.select({ name: 'notes', size: 10, type: 'text/plain' });
  assert.equal(u.error, 'This file type cannot be attached.', 'no extension, no type');
  await u.select(u.file([], 'empty.txt', 'text/plain'));
  assert.equal(u.error, 'Empty files cannot be attached.');
  await u.select({ name: 'huge.zip', size: 25 * 1024 * 1024 + 1, type: 'application/zip' });
  assert.equal(u.error, 'Each file must be 25 MiB or smaller.');
  assert.equal(u.chips().length, 0);
  await u.select(...['a', 'b', 'c', 'd', 'e'].map(name => u.file([`made-up ${name}`], `${name}.txt`)));
  await waitFor(() => u.chips().length === 5, 'five chips');
  await u.select(u.file(['made-up f'], 'f.txt'));
  assert.equal(u.error, 'At most 5 files can be attached.');
  assert.equal(u.chips().length, 5);
  assert.equal(u.calls.some(call => call.type === 'chatUploadBlob'), false);
});

test('images and documents together count to five', async t => {
  const u = fixture(t);
  await u.select(...['a', 'b', 'c'].map(name => u.file([`made-up ${name}`], `${name}.pdf`)));
  await u.select(u.file([new Uint8Array([1, 2, 3, 4])], 'one.png', 'image/png'), u.file([new Uint8Array([5, 6, 7, 8])], 'two.png', 'image/png'));
  await waitFor(() => u.chips().length === 5, 'five mixed chips');
  await u.select(u.file([new Uint8Array([9, 9, 9, 9])], 'three.png', 'image/png'));
  assert.equal(u.error, 'At most 5 files can be attached.');
});

test('a mixed send uploads the image as today and the document with its purpose and name', async t => {
  const u = fixture(t);
  await u.select(u.file([new Uint8Array([1, 2, 3, 4])], 'photo.png', 'image/png'), u.file(['made-up plan body'], 'Fixture plan.pdf', 'application/pdf'));
  await waitFor(() => u.chips().length === 2, 'two chips');
  u.input.value = 'please review';
  u.input.dispatchEvent(new u.dom.window.Event('input', { bubbles: true }));
  u.send.click();
  await waitFor(() => u.calls.some(call => call.type === 'sendTurn'), 'the mixed send');
  const uploads = u.calls.filter(call => call.type === 'chatUploadBlob').map(call => call.payload);
  assert.equal(uploads.length, 2);
  assert.deepEqual(Object.keys(uploads[0]).sort(), ['dataBase64', 'sizeHintBytes'], 'the image upload is unchanged');
  assert.equal(uploads[1].purpose, 'chat_attachment');
  assert.equal(uploads[1].filename, 'Fixture plan.pdf');
  assert.equal(uploads[1].sizeHintBytes, 17);
  const [, text, descriptors] = u.calls.find(call => call.type === 'sendTurn').args;
  assert.equal(text, 'please review');
  assert.equal(descriptors[0].mime, 'image/png');
  assert.equal(descriptors[0].key, 'a'.repeat(64));
  assert.equal(descriptors[0].width, 16);
  assert.deepEqual(descriptors[1], { key: '2'.repeat(64), upload_id: 'upload-fixture-2', mime: 'application/pdf',
    filename: 'Fixture_plan.pdf', size: 17 });
  await waitFor(() => u.chips().length === 0, 'the sent draft to clear');
});

test('a failed document upload keeps the draft, and sending again uploads it again with its purpose', async t => {
  const u = fixture(t, { upload: (payload, count) => count === 1
    ? { ok: false, code: 'type_mismatch', error: 'This file’s contents do not match its type.' }
    : { ok: true, blob_sha: 'c'.repeat(64), upload_id: 'upload-fixture-retry', bytes: payload.sizeHintBytes,
      size_bytes: payload.sizeHintBytes, media_type: 'text/plain', filename: 'notes.txt' } });
  await u.select(u.file(['made-up notes\n'], 'notes.txt'));
  await waitFor(() => u.chips().length === 1, 'the chip');
  u.send.click();
  await waitFor(() => u.error, 'the upload error');
  assert.equal(u.error, 'This file’s contents do not match its type.');
  assert.equal(u.chips().length, 1);
  assert.equal(u.calls.some(call => call.type === 'sendTurn'), false);
  u.send.click();
  await waitFor(() => u.calls.some(call => call.type === 'sendTurn'), 'the resend');
  const uploads = u.calls.filter(call => call.type === 'chatUploadBlob');
  assert.equal(uploads.length, 2);
  assert.ok(uploads.every(call => call.payload.purpose === 'chat_attachment' && call.payload.filename === 'notes.txt'));
  assert.deepEqual(u.calls.find(call => call.type === 'sendTurn').args[2], [{ key: 'c'.repeat(64),
    upload_id: 'upload-fixture-retry', mime: 'text/plain', filename: 'notes.txt', size: 14 }]);
});

test('an upload reply without a managed upload id is a failure, never a plain send', async t => {
  const u = fixture(t, { upload: () => ({ ok: true, blob_sha: 'd'.repeat(64) }) });
  await u.select(u.file(['made-up notes\n'], 'notes.txt'));
  await waitFor(() => u.chips().length === 1, 'the chip');
  u.send.click();
  await waitFor(() => u.error, 'the upload error');
  assert.equal(u.error, 'File upload failed.');
  assert.equal(u.calls.some(call => call.type === 'sendTurn'), false);
  assert.ok(u.calls.filter(call => call.type === 'chatUploadBlob').every(call => call.payload.purpose === 'chat_attachment'));
});

test('a staged document is not sent after the ability goes away', async t => {
  const tracker = ability();
  const u = fixture(t, { documents: tracker });
  await u.select(u.file(['made-up notes\n'], 'notes.txt'));
  await waitFor(() => u.chips().length === 1, 'the chip');
  tracker.disconnected();
  u.send.click();
  await waitFor(() => u.error, 'the refusal');
  assert.equal(u.error, 'Files cannot be sent right now. Remove the file to send the rest.');
  assert.equal(u.calls.length, 0);
  assert.equal(u.chips().length, 1);
});

test('paste stays images only', async t => {
  const u = fixture(t);
  const pdf = u.file(['made-up plan body'], 'plan.pdf', 'application/pdf');
  const event = new u.dom.window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { items: [{ kind: 'file', type: pdf.type, getAsFile: () => pdf }], files: [pdf] } });
  u.input.dispatchEvent(event);
  for (let index = 0; index < 6; index++) await flush();
  assert.equal(u.chips().length, 0);
  assert.equal(u.error, '');
});

test('a pasted image named like a document stays on the image path', async t => {
  const u = fixture(t);
  const pasted = u.file([new Uint8Array([1, 2, 3, 4])], 'plan.pdf', 'image/png');
  const event = new u.dom.window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { items: [{ kind: 'file', type: pasted.type, getAsFile: () => pasted }], files: [pasted] } });
  u.input.dispatchEvent(event);
  await waitFor(() => u.chips().length === 1, 'the pasted image chip');
  const chip = u.chips()[0];
  assert.equal(chip.dataset.attachmentKind, undefined);
  assert.ok(chip.querySelector('img'));
  assert.equal(u.images, 1, 'the paste is decoded as an image');
});

test('the thread composers offer no documents', async t => {
  for (const options of [{ scoped: true }, { registered: { verify: async () => {} } }]) {
    const u = fixture(t, options);
    assert.equal(u.fileInput.accept, IMAGE_ACCEPT);
    await u.select(u.file(['made-up plan body'], 'plan.pdf', 'application/pdf'));
    assert.equal(u.error, 'Only JPEG and PNG image attachments are supported.');
    assert.equal(u.chips().length, 0);
  }
});

test('without the ability a document keeps today’s image-only refusal', async t => {
  const u = fixture(t, { documents: ability(false) });
  await u.select(u.file(['made-up plan body'], 'plan.pdf', 'application/pdf'));
  assert.equal(u.error, 'Only JPEG and PNG image attachments are supported.');
  assert.equal(u.chips().length, 0);
});

test('a document stays with its draft when the box is mounted again, and is sent from there', async t => {
  const u = fixture(t);
  await u.select(u.file(['made-up plan body'], 'plan.pdf'));
  await waitFor(() => u.chips().length === 1, 'the document chip');
  const id = u.chips()[0].dataset.attachmentId;
  await u.remount();
  assert.deepEqual(u.chips().map(chip => [chip.dataset.attachmentId, chip.dataset.attachmentKind]), [[id, 'document']]);
  assert.equal(u.send.hidden, false);
  u.send.click();
  await waitFor(() => u.calls.some(call => call.type === 'sendTurn'), 'the send');
  assert.equal(u.calls.find(call => call.type === 'sendTurn').args[2][0].upload_id, 'upload-fixture-1');
  await waitFor(() => u.chips().length === 0, 'the sent draft to clear');
  await u.remount();
  assert.equal(u.chips().length, 0);
});

test('a document belongs to the account that picked it', async t => {
  const drafts = createAccountDrafts(), u = fixture(t, { drafts });
  drafts.name('first');
  await u.select(u.file(['made-up plan body'], 'plan.pdf'));
  await waitFor(() => u.chips().length === 1, 'the document chip');
  drafts.name('second');
  assert.equal(u.chips().length, 0);
  assert.equal(u.send.hidden, true);
  await u.remount();
  assert.equal(u.chips().length, 0);
  drafts.name('first');
  assert.equal(u.chips()[0].querySelector('.next-composer-attachment-name').textContent, 'plan.pdf');
});

test('an account change during a document upload sends nothing and keeps the document with its account', async t => {
  let finish;
  const drafts = createAccountDrafts(), u = fixture(t, { drafts, upload: () => new Promise(resolve => {
    finish = () => resolve({ ok: true, blob_sha: 'e'.repeat(64), upload_id: 'upload-fixture-held' }); }) });
  drafts.name('first');
  await u.select(u.file(['made-up plan body'], 'plan.pdf'));
  await waitFor(() => u.chips().length === 1, 'the document chip');
  u.send.click(); await waitFor(() => finish, 'the held upload');
  drafts.name('second'); finish();
  for (let index = 0; index < 20; index++) await flush();
  assert.equal(u.calls.some(call => call.type === 'sendTurn'), false);
  assert.equal(u.chips().length, 0);
  drafts.name('first');
  assert.equal(u.chips().length, 1);
  assert.equal(u.error, 'The account changed. Check your message and send again.');
});

test('a document that is still being read holds the send back', async t => {
  const u = fixture(t), read = u.dom.window.FileReader.prototype.readAsDataURL;
  let start;
  u.dom.window.FileReader.prototype.readAsDataURL = function (file) { start = () => read.call(this, file); };
  await u.select(u.file(['made-up plan body'], 'plan.pdf'));
  u.write('see attached'); u.send.click();
  assert.equal(u.error, 'Wait for the files to finish loading before sending.');
  assert.deepEqual([u.chips().length, u.calls.length], [0, 0]);
  start(); await waitFor(() => u.chips().length === 1, 'the document chip');
});

test('a reply to a thread from the assistant’s composer takes no document', async t => {
  let reply = null;
  const u = fixture(t, { replyTarget: () => reply });
  await u.select(u.file(['made-up plan body'], 'plan.pdf'));
  await waitFor(() => u.chips().length === 1, 'the document chip');
  reply = { messageId: 'message-1', connected: () => true, check: async () => true, verify: async () => {} };
  u.fileInput.click = () => {};
  u.document.querySelector('[data-next-attach]').click();
  assert.equal(u.fileInput.accept, IMAGE_ACCEPT);
  await u.select(u.file(['made-up notes\n'], 'notes.txt'));
  assert.equal(u.error, 'Only JPEG and PNG image attachments are supported.');
  u.send.click();
  assert.equal(u.error, 'Files cannot be sent right now. Remove the file to send the rest.');
  assert.deepEqual([u.chips().length, u.calls.length], [1, 0]);
  reply = null; u.send.click();
  await waitFor(() => u.calls.some(call => call.type === 'sendTurn'), 'the message to the assistant itself');
});
