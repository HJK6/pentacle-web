'use strict';

const { createThreadOutbox } = require('./thread_outbox');
const { createThreadDraftQueue } = require('./thread_draft_queue');
const { openThreadIndexedStore, THREAD_STORE } = require('./thread_indexed_store');
const { draftRecord } = require('./draft_records');

const RECEIPT_LIMIT_MS = 10000;
const ON_ITS_WAY = new Set(['queued', 'dispatched']), UNSETTLED = new Set(['failed', 'indeterminate']);

// The draft of a direct chat lasts for the page. A message with a new picture or document is saved besides,
// because a reload loses its files: one entry for each chat with the words, the names of the files and the
// number of the request. It belongs to that one message and to the box it came from.
// - A chat has one such message on its way. Until it is settled the box sends no other one (`draft.waits`).
// - Until it leaves, the entry is what the box holds: a change there is a change of the entry.
// - Confirmed, it is gone. A new page asks for the receipt first. If the message did not arrive, the words are back
//   in the box and the files are named. Then the entry follows the box until that is sent or emptied.
// Nothing is sent by itself, and no thread takes the entry over (draft_records.js `take`).
function createDirectDrafts({ cc, env, drafts, chatStore }) {
  const places = new Map(), wanted = new Set(), reads = new Map(), ready = new Set();
  const key = stream => JSON.stringify(['direct-chat', stream]);
  const box = (at, stream) => JSON.stringify([at.namespace, stream]);
  const paint = own => own.pictures.say();

  // Where the signed-in account keeps its drafts. Null without an account; without an answer it throws.
  async function place() {
    if (!env.indexedDB || typeof cc?.threadScopeGet !== 'function') return null;
    const scope = await cc.threadScopeGet();
    if (scope === undefined) throw new Error('Account unknown');
    const namespace = scope?.namespace;
    if (!namespace) return null;
    if (!places.has(namespace)) {
      const opened = openThreadIndexedStore({ indexedDB: env.indexedDB, name: THREAD_STORE }).then(store => {
        const outbox = createThreadOutbox({ scope: namespace, clientId: 'web-profile', store: { async transact(work) {
          if ((await cc.threadScopeGet())?.namespace !== namespace) throw new Error('Account changed');
          return store.transact(work);
        } } });
        return { namespace, outbox, queue: createThreadDraftQueue({ namespace, outbox }) };
      });
      places.set(namespace, opened);
      opened.catch(() => places.delete(namespace));
    }
    return places.get(namespace);
  }

  function save(at, stream, own) {
    const { entry } = own;
    if (!entry) return Promise.resolve();
    const { text, missing } = entry.left || { text: own.text, missing: own.pictures.missing() };
    if (!text && !missing.length) { own.entry = null; own.save = undefined; }
    return at.queue.save(key(stream), text, own.entry?.request, undefined, undefined, missing);
  }
  function attach(at, stream, own, entry) {
    own.entry = entry;
    own.save = () => { save(at, stream, own).catch(() => { /* The queue keeps the words for this page. */ }); };
  }
  function clear(at, stream, own) {
    own.entry = null; own.save = undefined;
    at.queue.save(key(stream), '').catch(() => {});
  }

  // Another page of this browser can be sending the message right now.
  function hold(id) {
    let release = () => {};
    void env.navigator?.locks?.request?.(id, () => new Promise(resolve => { release = resolve; }))?.catch?.(() => {});
    return () => release();
  }
  const heldElsewhere = async id => !!(await env.navigator?.locks?.query?.().catch(() => null))?.held?.some(lock => lock.name === id);

  // True or false from the daemon, null when it does not say in time.
  async function arrived(stream, request) {
    let timer;
    try {
      const reply = await Promise.race([cc.chatSendReceipt(stream, request),
        new Promise(resolve => { timer = globalThis.setTimeout(resolve, RECEIPT_LIMIT_MS); })]);
      if (reply?.ok === false || typeof reply?.found !== 'boolean') return null;
      const receipt = reply.receipts?.[0];
      return reply.found && receipt?.delivery !== 'not_landed' && receipt?.receipt_state !== 'not_landed';
    } catch (_) { return null; } finally { globalThis.clearTimeout(timer); }
  }

  async function read(at, stream) {
    const { text, missing, resumeId: request } = await at.queue.load(key(stream), at.outbox);
    if ((!text && !missing) || drafts.get(stream)?.entry) return true;
    if (request && await heldElsewhere(box(at, stream))) return false;
    drafts.name(at.namespace);
    const own = draftRecord(drafts, stream, env);
    own.waits = true; paint(own);
    try {
      while (own.claim.held) await own.claim.settled();
      const answer = request ? await arrived(stream, request) : false;
      if (answer) { clear(at, stream, own); return true; }
      own.text = [text, own.text].filter(Boolean).join('\n'); own.version++;
      attach(at, stream, own, {});
      own.pictures.leaveOut(answer === null ? (missing || []).map(({ name }) => ({ name, unsure: true })) : missing);
      own.save?.();
      return true;
    } finally { own.waits = false; paint(own); }
  }

  // Once for each page and account.
  async function recover(stream) {
    const at = await place();
    if (!at) return;
    const id = box(at, stream);
    if (!reads.has(id)) reads.set(id, read(at, stream).then(done => { if (done) ready.add(id); }, () => { reads.delete(id); }));
    await reads.get(id);
  }

  return {
    recover(stream) { wanted.add(stream); return recover(stream).catch(() => {}); },
    // The account was not known when the box opened.
    again() { for (const stream of wanted) void recover(stream).catch(() => {}); },
    // Before the first upload of a message. Null when nothing can be saved: then it is sent as it is.
    async keep(stream, own) {
      let at;
      try { at = await place(); } catch (_) { return null; }
      if (!at || !ready.has(box(at, stream))) return null;
      const entry = { request: `send-${env.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`}` };
      const { request } = entry, release = hold(box(at, stream)), mine = () => own.entry === entry;
      attach(at, stream, own, entry);
      try { await save(at, stream, own); } catch (_) { release(); if (mine()) clear(at, stream, own); return null; }
      return { request,
        failed() { release(); entry.request = undefined; if (mine()) own.save(); },
        // The message leaves. A box that was changed since Send keeps its own words, and they are no longer this message.
        leaves(text, files, unchanged) {
          if (!mine()) return;
          if (unchanged) entry.left = { text, missing: files }; else entry.request = undefined;
        },
        follow(id) {
          let stop = null, ended = false;
          own.waits = true;
          const look = () => {
            if (ended) return;
            const send = chatStore.getState?.()?.optimisticSends?.[id];
            // A working agent keeps the message in its own queue. It has arrived there.
            const accepted = send?.action_committed === true || send?.provider_queued === true;
            const waits = !accepted && ON_ITS_WAY.has(send?.status), open = waits || (!accepted && UNSETTLED.has(send?.status));
            if (own.waits !== waits && (!own.entry || mine())) { own.waits = waits; paint(own); }
            if (open && (mine() || waits)) {
              // Retry sends under a new number.
              if (mine() && entry.left && send.request_id && send.request_id !== entry.request) { entry.request = send.request_id; own.save(); }
              return;
            }
            ended = true; stop?.(); release();
            if (!open && mine() && entry.left) clear(at, stream, own);
          };
          stop = chatStore.subscribe?.(look); look();
          if (ended) stop?.();
        } };
    },
  };
}

module.exports = { createDirectDrafts };
