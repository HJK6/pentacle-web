'use strict';
const { decodeThreadShow } = require('../../pentacle-chat-core/src/services/threadTimeline.ts');
const { ARCHIVE, canArchive, shownLead, sendChange, refusal } = require('./thread_manage');

const unusedKey = (namespace, id) => JSON.stringify(['thread-unused', namespace, id]);

// A New thread that this browser started and left without a word is taken back. Only the browser knows
// whether words, files or a recording wait for it, and only the service knows whether anything was written.
// `waiting(id, lead)` answers for the browser. Any doubt leaves the thread in the list, and nothing is said.
function createUnusedChats({ cc, env, namespace, store, nextId, waiting, onGone = () => {} }) {
  const locks = env.navigator?.locks, lockName = id => JSON.stringify(['thread-open', namespace, id]);
  const forget = id => store.transact(tx => tx.put(unusedKey(namespace, id), null));
  let shown = null;
  // While a page shows a thread, no page of this browser takes it back.
  function open(id) {
    if (!id || !locks) return;
    let release;
    const closed = new Promise(resolve => { release = resolve; });
    shown = { id, release, done: locks.request(lockName(id), { mode: 'shared' }, () => closed).catch(() => {}) };
  }
  async function leave() {
    if (!shown) return;
    const { id, release, done } = shown;
    shown = null; release(); await done;
    await takeBack(id);
  }
  async function takeBack(id) {
    try {
      if (!await store.transact(tx => tx.get(unusedKey(namespace, id)))) return;
      await locks.request(lockName(id), { ifAvailable: true }, async lock => {
        if (!lock) return;
        const show = decodeThreadShow(await cc.threadShow(namespace, id, 'composite_v2', 'refresh'), id);
        if (!show) return;
        if (show.state !== 'finished' && show.merged_into === null) {
          const lead = shownLead(show);
          if (!canArchive(show) || !show.revision || await waiting(id, lead)) return;
          if (shown?.id === id) return; // They came straight back.
          try {
            await sendChange(cc, namespace, { type: ARCHIVE, thread_id: id, request_id: nextId(),
              expected_revision: show.revision, expected_lead: lead, only_empty: true });
            onGone(id);
          } catch (error) { if (refusal(error) !== 'thread_chat_used') return; }
        }
        await forget(id);
      });
    } catch (_) { /* The next look at the list tries again. */ }
  }
  // Threads that a closed page or a lost connection left behind.
  async function catchUp() {
    if (!locks) return;
    try {
      const prefix = unusedKey(namespace, '').slice(0, -3);
      const keys = await store.transact(async tx => await tx.keys?.() ?? []);
      for (const key of keys) if (key.startsWith(prefix)) await takeBack(JSON.parse(key)[2]);
    } catch (_) { /* The next look at the list tries again. */ }
  }
  return { open, leave, catchUp };
}
module.exports = { createUnusedChats, unusedKey };
