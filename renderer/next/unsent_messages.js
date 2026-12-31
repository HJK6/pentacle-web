'use strict';

const KEY = 'pentacle.next.unsent';
const readable = row => !!row && ['streamId', 'text', 'requestId', 'optimisticId'].every(key => row[key] && typeof row[key] === 'string')
  && Number.isFinite(row.createdAt);

// A message that has not arrived lives in the page's memory. This tab keeps its words besides, so a reload shows the
// same row again: a failed one with Retry, an open one until the service says what became of it. Nothing is sent by
// itself, and the words never go back into the box. A message with files has its own record (direct_drafts.js).
// `shared`: several people can open this page. There a message is kept and shown only for the account that wrote it.
function createUnsentMessages({ env, store, shared = false, guard, onOpen = () => {} }) {
  let account, waiting = read(), written = null, ended = false;
  function read() {
    try { const rows = JSON.parse(env.sessionStorage.getItem(KEY)); return Array.isArray(rows) ? rows.filter(readable) : []; } catch (_) { return []; }
  }
  function write() {
    const rows = [...waiting, ...(shared && !account ? [] : (store.savedSends?.() || []).map(row => ({ ...row, account })))];
    // In a full storage the newest go without a copy, the earlier ones keep theirs as they are now.
    for (let count = rows.length; count > 0; count--) {
      try { env.sessionStorage.setItem(KEY, JSON.stringify(rows.slice(0, count))); return; } catch (_) { /* One less. */ }
    }
    // Nothing can be written. An older copy stays only while it is about the same requests: any other would offer a
    // message again that went out since.
    const same = old => rows.some(row => row.optimisticId === old.optimisticId && row.requestId === old.requestId);
    if (rows.length && read().every(same)) return;
    try { env.sessionStorage.removeItem(KEY); } catch (_) {}
  }
  // Both paths require the writer on a shared page. A definite refusal can
  // return to its thread after the old agent leaves the list.
  const due = row => (!shared || (account && row.account === account))
    && (store.getState().sessions.some(session => session.stream_id === row.streamId)
      || (row.failure && !row.unproved && account && row.registration?.namespace === account
        && row.registration.streamId === row.streamId && row.registration.threadId));
  function look() {
    for (let row; (row = waiting.find(due));) {
      waiting = waiting.filter(other => other !== row); written = null;
      try {
        store.restoreSend(row, row.registration && guard(row.registration));
        if (row.failure === undefined || row.unproved) onOpen();
      } catch (error) { console.warn('[web] saved message not restored:', error?.name); }
    }
    const { optimisticSends } = store.getState();
    if (ended || optimisticSends === written) return;
    written = optimisticSends;
    write();
  }
  store.subscribe(look); look();
  return {
    name(next) {
      if (next === account) return;
      account = next;
      if (shared) waiting = waiting.filter(row => row.account === next);
      written = null; look();
    },
    // The person signed out here: nothing they wrote stays in this browser.
    forget() { ended = true; waiting = []; try { env.sessionStorage.removeItem(KEY); } catch (_) {} },
  };
}

module.exports = { createUnsentMessages };
