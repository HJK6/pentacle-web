'use strict';

const { createDraftClaim } = require('./draft_claim');
const { UNSUPPORTED_TYPE, documentType, isDocument } = require('./composer_documents');

const ATTACHMENT_LIMIT = 5;
const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
const ATTACHMENT_MIMES = new Set(['image/jpeg', 'image/png']);
const READ_LIMIT_MS = 60000;

function randomId(env, prefix) {
  const uuid = env.crypto?.randomUUID?.();
  return uuid ? `${prefix}-${uuid}` : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

const cannotRead = noun => `Can’t read this ${noun}`;

function readFileAsDataBase64(file, env, noun = 'image') {
  const Reader = env.FileReader || globalThis.FileReader;
  if (!Reader) return Promise.reject(new Error(cannotRead(noun)));
  return new Promise((resolve, reject) => {
    const reader = new Reader();
    reader.onload = () => {
      const value = String(reader.result || '');
      resolve(value.includes(',') ? value.slice(value.indexOf(',') + 1) : value);
    };
    reader.onerror = () => reject(reader.error || new Error(cannotRead(noun)));
    reader.readAsDataURL(file);
  });
}

function readImageDimensions(previewUrl, env) {
  const ImageClass = env.Image || globalThis.Image;
  if (!ImageClass) return Promise.resolve({});
  return new Promise(resolve => {
    const image = new ImageClass();
    image.onload = () => resolve({ width: image.naturalWidth || undefined, height: image.naturalHeight || undefined });
    image.onerror = () => resolve({});
    image.src = previewUrl;
  });
}

function decodedBase64Length(value) {
  const padding = (String(value).match(/=+$/) || [''])[0].length;
  return Math.floor(String(value).length * 3 / 4) - padding;
}

// The pictures of one draft. A picture belongs to it from the pick on, whichever
// box shows the draft, and never counts as an edit of its words. A document that a
// direct chat picks (`kind: 'document'`) lies among them and is never decoded as one.
function createDraftPictures(env) {
  const views = new Set(), urls = () => env.URL || globalThis.URL;
  const limit = Math.min(ATTACHMENT_LIMIT, Math.max(1, Math.floor(Number(env.PentacleChatCore?.MAX_CHAT_ATTACHMENTS) || ATTACHMENT_LIMIT)));
  let items = [], notice = '', left = [], tried = false;
  // Without an open box the message waits for the next one.
  function changed(message = '') {
    if (message) notice = message;
    for (const view of [...views]) view(notice);
    if (views.size) notice = '';
  }
  // A sent message still shows the local preview, so its address is kept.
  function drop(gone, keepPreview = false) {
    const leaving = items.filter(item => gone.includes(item));
    items = items.filter(item => !gone.includes(item));
    if (!keepPreview) for (const item of leaving) if (item.previewUrl) urls()?.revokeObjectURL?.(item.previewUrl);
    changed();
  }
  async function read(item, file) {
    let timer;
    const document = isDocument(item), noun = document ? 'file' : 'image', unread = cannotRead(noun);
    try {
      const [dataBase64, { width, height }] = await Promise.race([
        Promise.all([readFileAsDataBase64(file, env, noun), document ? {} : readImageDimensions(item.previewUrl, env)]),
        new Promise((_, reject) => { timer = globalThis.setTimeout(() => reject(new Error(unread)), READ_LIMIT_MS); }),
      ]);
      if ((!document && (!width || !height)) || decodedBase64Length(dataBase64) !== item.bytes)
        throw new Error(unread);
      Object.assign(item, { dataBase64, width, height, reading: false });
      if (items.includes(item)) changed();
    } catch (reason) {
      if (!items.includes(item)) return;
      drop([item]);
      changed(reason instanceof Error ? reason.message : unread);
    } finally { globalThis.clearTimeout(timer); }
  }
  return {
    get items() { return items; },
    reading: () => items.some(item => item.reading),
    shown: () => views.size > 0,
    watch(view) {
      views.add(view);
      return () => views.delete(view);
    },
    takeNotice() { const message = notice; notice = ''; return message; },
    // Files that did not come along with the words of this draft: `moved` when a thread took the words of a
    // chat, otherwise lost with the page, `unsure` when their message may have left. Said until the draft is sent or empty, and saved with its words.
    leaveOut(files = []) {
      const more = files.filter(({ name, moved }) => !items.some(item => item.name === name)
        && !left.some(file => file.name === name && !!file.moved === !!moved));
      if (more.length) { left = [...left, ...more]; changed(); }
    },
    get leftOut() {
      const said = (kind, one, many) => {
        const names = left.filter(file => (file.moved ? 'moved' : file.unsure ? 'unsure' : 'lost') === kind).map(file => file.name);
        return names.length ? `${names.join(', ')} ${names.length > 1 ? many : one}` : '';
      };
      return [said('moved', 'was not moved', 'were not moved'),
        said('lost', 'was not sent', 'were not sent'),
        said('unsure', 'may have been sent', 'may have been sent')].filter(Boolean).join(' · ');
    },
    // What a new page would miss: after Send also the files that are only on this page.
    missing: () => [...left, ...(tried ? items.filter(item => !item.saved).map(item => ({ name: item.name })) : [])],
    trySend() { tried = true; },
    forgetLeftOut() { left = []; tried = false; },
    attachedAgain(files) { left = left.filter(file => file.moved || !files.some(({ name }) => name === file.name)); },
    drop,
    say: changed,
    // Pictures of a draft that continues in this box.
    adopt(more) { items = [...items, ...more.filter(item => !items.includes(item))]; changed(); },
    // A message names the pictures it takes before it is stored. Once it is found
    // in the store they have left the draft, whichever box looks.
    carry(taken, message) {
      if (taken.some(item => !items.includes(item))) return false;
      for (const item of taken) item.messages = [...(item.messages || []), message];
      return true;
    },
    carried: () => items.some(item => item.messages),
    left(messages) {
      const gone = items.filter(item => item.messages?.some(id => messages.includes(id)));
      if (gone.length) drop(gone);
    },
    // `offered`: this box takes documents now. Only a picked file can be one, by its extension whatever
    // type the browser reports, so a PDF reported as an image is never decoded. A paste stays a picture.
    async pick(files, { offered = false, picked = false } = {}) {
      const selected = Array.from(files || []), added = [];
      const typeOf = file => offered && picked ? documentType(file) : null;
      const accepted = selected.filter(file => file && (typeOf(file) || ATTACHMENT_MIMES.has(String(file.type || '').toLowerCase())));
      let problem = accepted.length === selected.length ? '' : offered ? UNSUPPORTED_TYPE : 'Only JPEG and PNG image attachments are supported.';
      for (const file of accepted) {
        if (items.length >= limit) { problem = `At most ${limit} ${offered ? 'files' : 'images'}`; break; }
        const bytes = Number(file.size), type = typeOf(file);
        if (!bytes || !Number.isSafeInteger(bytes) || bytes > ATTACHMENT_MAX_BYTES) {
          problem = bytes ? `At most 25 MiB for each ${type ? 'file' : 'image'}` : `This ${type ? 'file' : 'image'} is empty`;
          continue;
        }
        if (type) {
          const item = { id: randomId(env, 'att'), kind: 'document', name: file.name, mime: type, bytes, reading: true };
          items.push(item); added.push([item, file]);
          continue;
        }
        const previewUrl = urls()?.createObjectURL?.(file);
        if (!previewUrl) { problem = 'Image preview is unavailable in this browser.'; continue; }
        const item = { id: randomId(env, 'att'), name: file.name || 'image', mime: file.type, bytes, previewUrl, reading: true };
        items.push(item); added.push([item, file]);
      }
      changed(problem);
      await Promise.all(added.map(([item, file]) => items.includes(item) && read(item, file)));
    },
    // The uploaded pictures that are stored with the draft, each one for itself, also when two are equal.
    // One that is already here stays the same picture.
    restore(images = []) {
      const known = items.filter(item => item.saved);
      items = [...images.map((saved, index) => {
        const at = known.findIndex(item => item.saved.key === saved.key);
        return at < 0 ? { saved, id: randomId(env, 'saved'), name: 'Image ' + (index + 1) } : known.splice(at, 1)[0];
      }), ...items.filter(item => !item.saved)];
      changed();
    },
  };
}

// The pictures of a saved thread or first message, for the life of the page.
// Their words have their own store.
const pages = new WeakMap();
function pagePictures(env, namespace, place) {
  if (!pages.has(env)) pages.set(env, new Map());
  const kept = pages.get(env), key = JSON.stringify([namespace, place]);
  if (!kept.has(key)) kept.set(key, createDraftPictures(env));
  return kept.get(key);
}

function discardPagePictures(env, namespace) {
  const kept = pages.get(env);
  if (!kept) return;
  for (const [key, pictures] of kept) {
    if (JSON.parse(key)[0] !== namespace) continue;
    kept.delete(key);
    pictures.drop(pictures.items);
  }
}

function createReturnedText() {
  // Refusals can arrive in either order, even after the box opens. Only rearrange the
  // untouched words we put at the front. An edit belongs to the writer.
  let returned = [];
  const words = rows => rows.map(row => row.text).join('\n');
  return (draft, text, order) => {
    if (text && order !== undefined) {
      const prefix = words(returned);
      if (prefix && (draft === prefix || draft.startsWith(prefix + '\n'))) draft = draft.slice(prefix.length);
      else returned = [];
      returned.push({ text, order });
      returned.sort((a, b) => a.order - b.order);
      draft = returned.length === 1 ? [text, draft].filter(Boolean).join('\n') : words(returned) + draft;
    } else {
      returned = [];
      draft = [text, draft].filter(Boolean).join('\n');
    }
    return draft;
  };
}

function draftRecord(drafts, key, env) {
  const previous = drafts.get(key);
  const record = previous && typeof previous === 'object'
    ? previous
    : { text: typeof previous === 'string' ? previous : '', version: 0 };
  if (typeof record.text !== 'string') record.text = '';
  if (!Number.isSafeInteger(record.version)) record.version = 0;
  record.pictures ??= createDraftPictures(env);
  // A remount shares the draft record while its first send still uploads or
  // checks registration.
  record.claim ??= createDraftClaim();
  drafts.set(key, record);
  return record;
}

// A thread keeps its draft when another agent takes over, so no agent is part of the key.
const threadDraftKey = id => JSON.stringify(['thread-chat', id]);
const isThreadDraft = key => key.startsWith('["thread-chat",');

// The drafts of the agent chats, by the account that wrote them. Only a name from the host
// changes the account. What was written before the first one goes to it as it is.
function createAccountDrafts() {
  const accounts = new Map(), boxes = new Set();
  let account = '', drafts = new Map();
  let suspended = null;
  return {
    get: key => drafts.get(key),
    set: (key, record) => drafts.set(key, record),
    watch(box) { boxes.add(box); return () => boxes.delete(box); },
    // A draft that goes on in another composer. One that is being sent stays, and one in an open box
    // unless that box closes for it. A saved message with files stays with the box it came from (direct_drafts.js).
    // `there`: its chat can still be opened.
    take(key, closing = false, there = true) {
      const record = drafts.get(key);
      if (!record || record.claim?.held || record.entry || (record.pictures?.shown() && !closing)) return null;
      drafts.delete(key);
      // No other composer takes documents. They stay in the agent's own chat while there is one, and the new box names them.
      const files = record.pictures?.items.filter(isDocument) || [];
      if (files.length && there) drafts.set(key, { text: '', version: 0, pictures: record.pictures });
      record.leftOut = !there || record.text || record.pictures?.items.length > files.length ? files.map(({ name }) => ({ name, moved: true })) : [];
      for (const box of [...boxes]) box();
      return record;
    },
    // Remove only thread edits until the same account has been verified again.
    suspendThreads(namespace, revoked, owns) {
      const held = new Map();
      for (const [key, record] of drafts) {
        if (!owns(key, record)) continue;
        drafts.delete(key);
        if (revoked) record.pictures?.drop(record.pictures.items);
        else held.set(key, record);
      }
      suspended = held.size ? { namespace, held } : null;
      for (const box of [...boxes]) box();
    },
    // True when another account takes over.
    name(next) {
      if (!next || (next === account && next !== suspended?.namespace)) return false;
      const taken = !!account && next !== account;
      if (taken) drafts = accounts.get(next) || new Map();
      if (next === suspended?.namespace) {
        for (const [key, record] of suspended.held) {
          const current = drafts.get(key);
          if (!current?.text && !current?.pictures?.items.length) drafts.set(key, record);
        }
        suspended = null;
      }
      accounts.set(next, drafts); account = next;
      for (const box of [...boxes]) box();
      return taken;
    },
  };
}

module.exports = { createReturnedText, threadDraftKey, isThreadDraft, createDraftPictures, pagePictures, discardPagePictures, draftRecord, createAccountDrafts };
