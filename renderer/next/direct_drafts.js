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
    const words = own.pictures.items.length ? own.claim.words(own.text) : own.text;
    const { text, missing } = entry.left || { text: words, missing: own.pictures.missing() };
    if (!text && !missing.length) { own.entry = null; own.save = undefined; }
    return at.queue.save(key(stream), text, own.entry?.request, undefined, undefined, missing);
  }
  function attach(at, stream, own, entry) {
    own.entry = entry;
    own.save = () => save(at, stream, own).catch(() => { /* The queue keeps the words for this page. */ });
  }
  function clear(at, stream, own) {
    own.entry = null; own.save = undefined;
    return at.queue.save(key(stream), '').catch(() => {});
  }

  // Release takes the final write promise so the next tab reads only after it commits.
  function hold(id) {
    let release;
    const settled = new Promise(resolve => { release = resolve; });
    void env.navigator?.locks?.request?.(id, () => settled)?.catch?.(() => {});
    return release;
  }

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
    if ((!text && !missing) || drafts.get(stream)?.entry) return;
    drafts.name(at.namespace);
    const own = draftRecord(drafts, stream, env);
    own.waits = true; paint(own);
    try {
      while (own.claim.held) await own.claim.settled();
      const answer = request ? await arrived(stream, request) : false;
      if (answer) { await clear(at, stream, own); return; }
      own.text = [text, own.text].filter(Boolean).join('\n'); own.version++;
      attach(at, stream, own, {});
      own.pictures.leaveOut(answer === null ? (missing || []).map(({ name }) => ({ name, unsure: true })) : missing);
      await own.save();
    } finally { own.waits = false; paint(own); }
  }

  // Once for each page and account.
  async function recover(stream) {
    const at = await place();
    const own = drafts.get(stream), warnOnReload = !at;
    if (own && !!own.warnOnReload !== warnOnReload) { own.warnOnReload = warnOnReload; paint(own); }
    if (!at) return;
    const id = box(at, stream);
    if (!reads.has(id)) {
      // Read after the sending tab finishes its last write, even if this box stays open.
      const load = () => read(at, stream);
      const pending = env.navigator?.locks?.request?.(id, { mode: 'shared' }, load) ?? load();
      reads.set(id, pending.then(() => ready.add(id), () => { reads.delete(id); }));
    }
    await reads.get(id);
  }

  return {
    recover(stream) { wanted.add(stream); return recover(stream).catch(() => {}); },
    // The account was not known when the box opened.
    again() { for (const stream of wanted) void recover(stream).catch(() => {}); },
    // Every file send is followed until it settles, even without an account to save it for.
    async keep(stream, own) {
      let at, release;
      const entry = {}, mine = () => own.entry === entry;
      try {
        at = await place();
        if (at && ready.has(box(at, stream))) {
          entry.request = `send-${env.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`}`;
          release = hold(box(at, stream));
          attach(at, stream, own, entry);
          await save(at, stream, own);
        }
      } catch (_) { release?.(mine() ? clear(at, stream, own) : undefined); }
      own.warnOnReload = !mine();
      return { request: mine() ? entry.request : undefined,
        failed() { entry.request = undefined; release?.(mine() ? own.save() : undefined); },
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
            ended = true; stop?.();
            release?.(!open && mine() && entry.left ? clear(at, stream, own) : undefined);
          };
          stop = chatStore.subscribe?.(look); look();
          if (ended) stop?.();
        } };
    },
  };
}

module.exports = { createDirectDrafts };
