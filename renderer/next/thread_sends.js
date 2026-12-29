'use strict';

const ON_ITS_WAY = new Set(['queued', 'dispatched', 'failed', 'indeterminate']);

// A message to a thread's own chat is stored under its own number before its box is empty. It stays stored until the
// daemon has it, the thread shows it in a row of its own, or the person deletes it. Messages to a thread without a
// chat are in the thread's outbox from the start and need nothing from here.
// A new page asks for the receipt under that number first. Only a message that did not arrive is shown again, with
// Retry. Without an answer it stays stored and is asked for again. Nothing is sent by itself. Retry takes a new number
// only after a refusal. One that was merely not found keeps its number, so it can never arrive twice.
function createThreadSends({ env, chatStore, place, arrived }) {
  const entries = new Map(), wanted = new Map();
  const lockName = (namespace, id) => JSON.stringify(['thread-send', namespace, id]);

  // The tab that follows a message holds its lock, so no other one offers it a second time.
  function hold(name) {
    const locks = env.navigator?.locks;
    if (!locks?.request) return Promise.resolve(() => {});
    return new Promise(resolve => {
      void locks.request(name, { ifAvailable: true }, lock => {
        if (!lock) { resolve(null); return undefined; }
        return new Promise(release => resolve(release));
      }).catch(() => resolve(null));
    });
  }
  function open(at, item, release) {
    let tail = Promise.resolve();
    const write = work => (tail = tail.catch(() => {}).then(work));
    const entry = { item, stop: null,
      save: change => write(() => at.outbox.putChatSend(item.threadId, Object.assign(item, change))),
      end() {
        entry.stop?.(); entries.delete(item.id);
        return write(() => at.outbox.dropChatSend(item.threadId, item.id)).catch(() => {}).finally(release);
      } };
    entries.set(item.id, entry);
    return entry;
  }
  function follow(entry, id, namespace) {
    const { item } = entry;
    let ended = false;
    entry.shown = id;
    const look = () => {
      if (ended) return;
      const send = chatStore.getState().optimisticSends?.[id];
      const refused = (chatStore.unsentThreadMessages?.(namespace, item.threadId) || []).some(row => row.id === id);
      if (refused) { if (!item.refused && !entry.missing) entry.save({ refused: true }).catch(() => {}); return; }
      const landed = send?.action_committed === true || send?.provider_queued === true;
      if (send && !landed && ON_ITS_WAY.has(send.status)) {
        entry.missing = false;
        if (item.refused || send.request_id !== item.request) entry.save({ refused: false, request: send.request_id }).catch(() => {});
        return;
      }
      // The list can lose its agent, and the row with it, before the answer comes.
      if (!send && !item.refused && !entry.missing) return;
      ended = true; void entry.end();
    };
    entry.stop = chatStore.subscribe(look); look();
    if (ended) entry.stop();
  }

  async function recover(namespace, threadId) {
    const at = await place();
    if (at?.namespace !== namespace) return;
    for (const item of await at.outbox.chatSends(threadId)) {
      if (entries.has(item.id)) continue;
      const release = await hold(lockName(namespace, item.id));
      if (!release) continue;
      if (entries.has(item.id)) { release(); continue; }
      const entry = open(at, item, release);
      const there = item.refused ? false : await arrived(item.lead.stream_id, item.request);
      if (there === null) { entries.delete(item.id); release(); continue; }
      if (there) { await entry.end(); continue; }
      entry.missing = !item.refused;
      chatStore.restoreUnsentThreadMessage({ id: item.id, namespace, threadId, lead: item.lead, text: item.text, attachments: item.attachments,
        ...(entry.missing && { request: item.request }) });
      follow(entry, item.id, namespace);
    }
  }

  return {
    // Null when this browser cannot store it. The message then has only its row on this page.
    async keep({ namespace, threadId, streamId, generation }, { text, attachments = [], request }) {
      let entry;
      try {
        const at = await place();
        if (at?.namespace !== namespace) return null;
        const id = env.crypto.randomUUID();
        const release = await hold(lockName(namespace, id));
        entry = open(at, { id, request: request || `send-${id}`, threadId, lead: { stream_id: streamId, generation }, text, attachments }, release || (() => {}));
        await entry.save();
      } catch (_) { void entry?.end(); return null; }
      return { request: entry.item.request, follow: sent => follow(entry, sent, namespace), failed: () => void entry.end() };
    },
    // The number of the row the thread makes of a refused message. It is the same one after a reload.
    rowId: shown => [...entries.values()].find(entry => entry.shown === shown)?.item.id,
    recover(namespace, threadId) { wanted.set(threadId, namespace); return recover(namespace, threadId).catch(() => {}); },
    again() { for (const [threadId, namespace] of wanted) void recover(namespace, threadId).catch(() => {}); },
  };
}

module.exports = { createThreadSends };
