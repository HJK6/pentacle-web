'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountComposer } = require('../renderer/next/composer');

const flush = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate, what) {
  for (let i = 0; i < 100; i++) { if (predicate()) return; await flush(); }
  assert.fail(`Timed out waiting for ${what}`);
}

// One composer seat that can be pointed at one chat after another, with the
// image decode and the upload held until the test lets them finish.
function seat(t) {
  const dom = new JSDOM('<div id="host"></div>');
  const document = dom.window.document;
  const sent = [], decoding = [], uploads = [], drafts = new Map();
  class Image { naturalWidth = 4; naturalHeight = 4; set src(_) { decoding.push(() => this.onload()); } }
  let urls = 0;
  const env = { isSecureContext: false, navigator: {}, FileReader: dom.window.FileReader, Image,
    URL: { createObjectURL: () => `blob:fixture-${++urls}`, revokeObjectURL() {} }, PentacleChatCore: {} };
  const cc = { chatUploadBlob: () => new Promise(resolve => uploads.push(() => resolve({ ok: true, blob_sha: 'a'.repeat(64) }))) };
  const chatStore = { getState: () => ({ sessions: [] }), sendTurn: (...args) => { sent.push(args); return `send-${sent.length}`; } };
  let composer = null;
  const open = async id => {
    await composer?.dispose();
    composer = mountComposer({ host: document.querySelector('#host'), streamId: id, drafts, cc, chatStore, env, recorder: {} });
  };
  t.after(async () => { await composer?.dispose(); dom.window.close(); });
  const $ = css => document.querySelector(css);
  const type = text => { $('textarea').value = text; $('textarea').dispatchEvent(new dom.window.Event('input')); };
  const key = options => {
    const event = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options });
    $('textarea').dispatchEvent(event);
    return event;
  };
  const image = (name, mime = 'image/png') => new dom.window.File([new Uint8Array([1, 2, 3, 4])], name, { type: mime });
  const item = file => ({ kind: 'file', type: file.type, getAsFile: () => file });
  const paste = clipboardData => {
    const event = new dom.window.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: clipboardData });
    $('textarea').dispatchEvent(event);
    return event;
  };
  // Lets every held image decode finish and waits for the chips to show.
  const decode = async chips => {
    await until(() => { decoding.splice(0).forEach(done => done()); return names().length === chips; }, `${chips} image chips`);
  };
  const names = () => [...document.querySelectorAll('.next-composer-attachment-name')].map(node => node.textContent);
  return { $, sent, decoding, uploads, drafts, open, type, key, image, item, paste, decode, names };
}

test('a send still uploading is not repeated, and finishing it keeps newer text and another chat\'s draft', async t => {
  const u = seat(t);
  await u.open('fixture:a');
  u.paste({ items: [u.item(u.image('one.png'))], files: [] });
  await u.decode(1);
  u.type('first message');
  u.$('[data-next-send]').click();
  await until(() => u.uploads.length === 1, 'the upload');
  assert.equal(u.$('[data-next-send]').disabled, true, 'Send waits for the upload');
  u.key();
  await flush();
  assert.equal(u.uploads.length, 1, 'Enter does not start the same send twice');
  u.type('written while uploading');
  await u.open('fixture:b');
  u.type('for the other chat');
  u.uploads[0]();
  await until(() => u.sent.length === 1, 'the send');
  await flush();
  assert.deepEqual(u.sent[0].slice(0, 2), ['fixture:a', 'first message']);
  assert.deepEqual(u.sent[0][2].map(image => image.name), ['one.png']);
  assert.equal(u.$('textarea').value, 'for the other chat');
  assert.equal(u.drafts.get('fixture:b').text, 'for the other chat');
  assert.equal(u.drafts.get('fixture:a').text, 'written while uploading');
  assert.deepEqual(u.drafts.get('fixture:a').pictures.items, [], 'the sent image left its draft');
});

test('an image still being read when the chat changes never reaches the other chat', async t => {
  const u = seat(t);
  await u.open('fixture:a');
  u.paste({ items: [u.item(u.image('late.png'))], files: [] });
  await until(() => u.decoding.length === 1, 'the decode');
  await u.open('fixture:b');
  u.decoding.splice(0).forEach(done => done());
  await until(() => !u.drafts.get('fixture:a').pictures.reading(), 'the original chat to finish reading');
  assert.deepEqual(u.names(), []);
  assert.deepEqual(u.drafts.get('fixture:b').pictures.items, []);
  assert.equal(u.$('.next-composer-error').hidden, true);
  await u.open('fixture:a');
  assert.deepEqual(u.names(), ['late.png']);
});

test('pasted images keep their order once each, later pastes add, and other clipboard content is left alone', async t => {
  const u = seat(t);
  await u.open('fixture:a');
  const png = u.image('first.png'), jpeg = u.image('second.jpg', 'image/jpeg');
  const event = u.paste({ items: [u.item(png), u.item(jpeg)], files: [png, jpeg] });
  assert.equal(event.defaultPrevented, false);
  await u.decode(2);
  assert.deepEqual(u.names(), ['first.png', 'second.jpg']);
  u.paste({ items: [u.item(png)], files: [png] });
  await u.decode(3);
  assert.deepEqual(u.names(), ['first.png', 'second.jpg', 'first.png']);

  const pdf = u.image('notes.pdf', 'application/pdf');
  for (const clipboard of [undefined, { items: [], files: [] }, { items: [u.item(pdf)], files: [pdf] },
    { items: [{ kind: 'file', type: 'image/png', getAsFile: () => null }], files: [] }]) {
    assert.equal(u.paste(clipboard).defaultPrevented, false);
  }
  await flush();
  assert.equal(u.names().length, 3);
  assert.equal(u.decoding.length, 0);
  assert.equal(u.$('.next-composer-error').hidden, true);

  const gif = u.image('moving.gif', 'image/gif');
  u.paste({ items: [u.item(gif)], files: [gif] });
  await until(() => !u.$('.next-composer-error').hidden, 'the refusal');
  assert.match(u.$('.next-composer-error').textContent, /Only JPEG and PNG/);
  assert.equal(u.names().length, 3);
});

test('Alt+Enter sends the same ordinary message as Enter, with no send option', async t => {
  const u = seat(t);
  await u.open('fixture:a');
  u.type('plain');
  assert.equal(u.key({ altKey: true }).defaultPrevented, true);
  await until(() => u.sent.length === 1, 'the Alt+Enter send');
  u.type('again');
  u.key();
  await until(() => u.sent.length === 2, 'the Enter send');
  assert.deepEqual(u.sent, [['fixture:a', 'plain', []], ['fixture:a', 'again', []]]);
});
