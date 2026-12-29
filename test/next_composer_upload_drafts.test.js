'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountComposer } = require('../renderer/next/composer');
const { createAccountDrafts } = require('../renderer/next/draft_records');
const { createDirectDrafts } = require('../renderer/next/direct_drafts');
const { fakeIndexedDB } = require('./helpers/thread_indexed_db');
const { openThreadIndexedStore, THREAD_STORE } = require('../renderer/next/thread_indexed_store');
const { createThreadOutbox } = require('../renderer/next/thread_outbox');

const flush = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate, description) {
  for (let index = 0; index < 50; index++) {
    if (predicate()) return;
    await flush();
  }
  assert.fail(`Timed out waiting for ${description}`);
}

// One page, one drafts map: opening a chat mounts a fresh composer over it.
function page(t, { indexedDB = fakeIndexedDB(), locks, namespace } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="host"></div></body>');
  const { window } = dom;
  const host = window.document.querySelector('#host');
  const drafts = createAccountDrafts();
  const optimisticSends = {}, listeners = new Set();
  const sends = [];
  const uploads = [];
  const env = {
    isSecureContext: true,
    indexedDB,
    navigator: { locks, mediaDevices: { getUserMedia: async () => ({}) } },
    FileReader: window.FileReader,
    Image: class { naturalWidth = 16; naturalHeight = 12; set src(_value) { queueMicrotask(() => this.onload()); } },
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
    PentacleChatCore: { MAX_CHAT_ATTACHMENTS: 5 },
    setInterval: () => 0, clearInterval() {},
  };
  const cc = {
    threadScopeGet: async () => namespace ? { namespace } : null,
    chatUploadBlob: () => new Promise(resolve => uploads.push(resolve)),
  };
  const chatStore = {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getState: () => ({ optimisticSends, sessions: ['fixture:a', 'fixture:b'].map(stream_id => ({ stream_id, session_kind: 'session' })) }),
    sendTurn(...args) {
      const id = 'optimistic-' + sends.push(args);
      optimisticSends[id] = { status: 'queued' };
      return id;
    },
  };
  const directDrafts = createDirectDrafts({ cc, env, drafts, chatStore });
  let controller = null;
  const $ = css => host.querySelector(css);
  t.after(async () => { await controller?.dispose(); window.close(); });
  return {
    window, sends, uploads,
    recover: () => directDrafts.recover('fixture:a'),
    status: () => $('[data-next-upload]').textContent,
    settle() {
      optimisticSends['optimistic-1'].action_committed = true;
      for (const fn of listeners) fn();
    },
    async open(streamId) {
      await controller?.dispose();
      controller = mountComposer({ host, streamId, drafts, directDrafts, cc, chatStore, env, recorder: {} });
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

test('without an account the browser asks before a reload that would lose the upload', async t => {
  const p = page(t);
  await p.open('fixture:a');
  p.type('keep this');
  await p.attach();
  const asks = () => { const event = new p.window.Event('beforeunload', { cancelable: true }); p.window.dispatchEvent(event); return event.defaultPrevented; };
  assert.equal(asks(), true);
  p.send();
  await until(() => p.uploads.length === 1, 'the upload');
  assert.equal(asks(), true);
  assert.equal(p.status(), 'Uploading');
  p.uploads[0]({ ok: true, blob_sha: 'a'.repeat(64) });
  await until(() => p.sends.length === 1, 'the send');
  assert.equal(p.status(), '');
  assert.equal(asks(), false);
  assert.equal(p.sends[0].length, 3, 'no stored request identity');
});

test('without an account a queued file holds the next send across a remount', async t => {
  const p = page(t);
  await p.open('fixture:a');
  await p.attach();
  p.send();
  await until(() => p.uploads.length === 1, 'first upload');
  p.uploads[0]({ ok: true, blob_sha: 'a'.repeat(64) });
  await until(() => p.sends.length === 1, 'first send');
  await p.open('fixture:b');
  await p.open('fixture:a');
  await p.attach();
  p.type('second');
  p.send();
  await flush();
  assert.equal(p.uploads.length, 1);
  assert.equal(p.status(), 'Sending');
  p.settle();
  p.send();
  await until(() => p.uploads.length === 2, 'second upload after acceptance');
});

test('a second tab saves its own upload once the first tab settles', async t => {
  const indexedDB = fakeIndexedDB(), namespace = 'fixture-profile';
  // Both tabs use the same Web Lock for this chat.
  let held, tail = Promise.resolve(), waiting = false;
  const locks = {
    async query() { waiting = !!held; return { held: held ? [{ name: held }] : [] }; },
    request(name, options, callback = options) {
      if (held === name) waiting = true;
      tail = tail.then(async () => {
        held = name;
        try { return await callback(); } finally { held = null; }
      });
      return tail;
    },
  };
  const first = page(t, { indexedDB, locks, namespace });
  await first.open('fixture:a');
  await first.recover();
  await first.attach();
  first.type('first');
  first.send();
  await until(() => first.uploads.length === 1, 'first upload');
  assert.equal(first.status(), 'Uploading');
  const second = page(t, { indexedDB, locks, namespace });
  await second.open('fixture:a');
  const recovered = second.recover();
  await until(() => waiting, 'the other tab holding the lock');
  first.uploads[0]({ ok: true, blob_sha: 'a'.repeat(64) });
  await until(() => first.sends.length === 1, 'first send');
  first.settle();
  await recovered;
  assert.equal(second.text(), '');
  await second.attach();
  second.type('second');
  second.send();
  await until(() => second.uploads.length === 1, 'second upload');
  const store = await openThreadIndexedStore({ indexedDB, name: THREAD_STORE });
  t.after(() => store.close());
  const outbox = createThreadOutbox({ scope: namespace, clientId: 'web-profile', store });
  const saved = await outbox.readDraftSnapshot(JSON.stringify(['direct-chat', 'fixture:a']));
  assert.equal(saved.text, 'second');
  assert.deepEqual(saved.missing, [{ name: 'fixture.png' }]);
});
