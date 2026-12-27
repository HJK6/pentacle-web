'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountComposer } = require('../renderer/next/composer');

const flush = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate, description) {
  for (let index = 0; index < 50; index++) {
    if (predicate()) return;
    await flush();
  }
  assert.fail(`Timed out waiting for ${description}`);
}

// One page, one drafts map: opening a chat mounts a fresh composer over it.
function page(t) {
  const dom = new JSDOM('<!doctype html><body><div id="host"></div></body>');
  const { window } = dom;
  const host = window.document.querySelector('#host');
  const drafts = new Map();
  const sends = [];
  const uploads = [];
  const env = {
    isSecureContext: true,
    navigator: { mediaDevices: { getUserMedia: async () => ({}) } },
    FileReader: window.FileReader,
    Image: class { naturalWidth = 16; naturalHeight = 12; set src(_value) { queueMicrotask(() => this.onload()); } },
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
    PentacleChatCore: { MAX_CHAT_ATTACHMENTS: 5 },
    setInterval: () => 0, clearInterval() {},
  };
  const cc = { chatUploadBlob: () => new Promise(resolve => uploads.push(resolve)) };
  const chatStore = {
    getState: () => ({ sessions: ['fixture:a', 'fixture:b'].map(stream_id => ({ stream_id, session_kind: 'session' })) }),
    sendTurn(...args) { sends.push(args); return 'optimistic-' + sends.length; },
  };
  let controller = null;
  const $ = css => host.querySelector(css);
  t.after(async () => { await controller?.dispose(); window.close(); });
  return {
    sends, uploads,
    async open(streamId) {
      await controller?.dispose();
      controller = mountComposer({ host, streamId, drafts, cc, chatStore, env, recorder: {} });
    },
    type(value) {
      $('[data-next-message]').value = value;
      $('[data-next-message]').dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    async attach() {
      const input = $('[data-next-file-input]');
      const image = new window.File([new Uint8Array([1, 2, 3, 4])], 'fixture.png', { type: 'image/png' });
      Object.defineProperty(input, 'files', { configurable: true, value: [image] });
      input.dispatchEvent(new window.Event('change', { bubbles: true }));
      await until(() => $('[data-attachment-id]'), 'the picture chip');
    },
    send: () => $('[data-next-send]').click(),
    remove: () => $('[data-next-remove-attachment]').click(),
    text: () => $('[data-next-message]').value,
    pictures: () => host.querySelectorAll('.next-composer-attachment').length,
  };
}

test('a picture stays with its chat until it is removed there', async t => {
  const p = page(t);
  await p.open('fixture:a');
  await p.attach();
  await p.open('fixture:b');
  assert.equal(p.pictures(), 0);
  await p.open('fixture:a');
  assert.equal(p.pictures(), 1);
  p.remove();
  await p.open('fixture:b');
  await p.open('fixture:a');
  assert.equal(p.pictures(), 0);
});

test('an upload that finishes after the reader left sends to its own chat and leaves the other draft', async t => {
  const p = page(t);
  await p.open('fixture:a');
  await p.attach();
  p.type('to chat a');
  p.send();
  await until(() => p.uploads.length === 1, 'the held upload');
  await p.open('fixture:b');
  p.type('draft b');
  p.uploads[0]({ ok: true, blob_sha: 'a'.repeat(64) });
  await until(() => p.sends.length === 1, 'the send');
  assert.deepEqual([p.sends[0][0], p.sends[0][1], p.sends[0][2].length], ['fixture:a', 'to chat a', 1]);
  assert.equal(p.text(), 'draft b');
  await p.open('fixture:a');
  assert.deepEqual([p.text(), p.pictures()], ['', 0]);
});

test('words typed while an earlier send is still uploading stay in the draft when it finishes', async t => {
  const p = page(t);
  await p.open('fixture:a');
  await p.attach();
  p.type('old words');
  p.send();
  await until(() => p.uploads.length === 1, 'the held upload');
  await p.open('fixture:b');
  await p.open('fixture:a');
  p.type('new words');
  p.uploads[0]({ ok: true, blob_sha: 'b'.repeat(64) });
  await until(() => p.sends.length === 1, 'the send');
  assert.equal(p.sends[0][1], 'old words');
  await p.open('fixture:b');
  await p.open('fixture:a');
  assert.deepEqual([p.text(), p.pictures()], ['new words', 0]);
});

test('a refused upload sends nothing and keeps the words and picture in their chat', async t => {
  const p = page(t);
  await p.open('fixture:a');
  await p.attach();
  p.type('keep me');
  p.send();
  await until(() => p.uploads.length === 1, 'the held upload');
  await p.open('fixture:b');
  p.uploads[0]({ ok: false, error: 'synthetic rejection' });
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(p.sends.length, 0);
  assert.deepEqual([p.text(), p.pictures()], ['', 0]);
  await p.open('fixture:a');
  assert.deepEqual([p.text(), p.pictures()], ['keep me', 1]);
});
