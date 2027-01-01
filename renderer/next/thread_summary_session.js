'use strict';
const { decodeThreadSummary } = require('../../pentacle-chat-core/src/services/threadSummary.ts');

// Transient supplemental reads. Neither page cursor can replace the current
// snapshot, and optional failures leave the conversation's authority alone.
function createThreadSummarySession({ request, nextId, onChange, isCurrent }) {
  let threadId = null, epoch = 0, requestOrder = 0, currentOrder = 0, current = null, freshness = null;
  const feeds = () => ({ events: { rows: [], cursor: null, pending: null, loaded: false, error: false }, decisions: { rows: [], cursor: null, pending: null, loaded: false, error: false } });
  let pages = feeds();
  const snapshot = () => ({ current, freshness, error: pages.events.error, decisionsError: pages.decisions.error, events: pages.events.rows, decisions: pages.decisions.rows,
    moreEvents: pages.events.loaded && pages.events.cursor !== null, moreDecisions: pages.decisions.loaded && pages.decisions.cursor !== null,
    eventsLoaded: pages.events.loaded, decisionsLoaded: pages.decisions.loaded,
    loading: !!pages.events.pending, loadingDecisions: !!pages.decisions.pending });
  // `kept` is what this thread showed when it was left. The next read replaces it.
  function clear(id = null, kept = null) {
    epoch++; threadId = id; current = kept?.current ?? null; freshness = kept?.freshness ?? null; currentOrder = requestOrder;
    pages = feeds();
    if (kept) for (const key of Object.keys(pages)) Object.assign(pages[key], kept.pages[key]);
    onChange(snapshot());
  }
  function keep() {
    const page = ({ rows, cursor, loaded, error }) => ({ rows, cursor, loaded, error });
    return { current, freshness, pages: { events: page(pages.events), decisions: page(pages.decisions) } };
  }
  function load({ decisions = false, more = false } = {}) {
    if (!threadId || !isCurrent(threadId)) return Promise.resolve();
    const key = decisions ? 'decisions' : 'events';
    let feed = pages[key];
    if (feed.pending) {
      if (more || !feed.morePending) return feed.pending;
      feed = pages[key] = { ...feeds()[key], rows: feed.rows };
    }
    if (more && (!feed.loaded || feed.cursor === null)) return Promise.resolve();
    const id = threadId, ticket = epoch, order = ++requestOrder, before = more ? feed.cursor : null, requestId = nextId();
    const valid = () => epoch === ticket && threadId === id && isCurrent(id) && pages[decisions ? 'decisions' : 'events'] === feed;
    const payload = { thread_id: id, request_id: requestId, ...(decisions ? { decisions: true } : {}), ...(before !== null ? { before } : {}) };
    const pending = Promise.resolve().then(() => request(payload)).then(reply => {
      if (!valid()) return;
      const page = decodeThreadSummary(reply, id, requestId, before, decisions);
      if (!page) throw new Error('Status unavailable');
      if (!more && order >= currentOrder) {
        currentOrder = order; current = page.current; freshness = page.freshness;
      }
      const bySequence = new Map((more ? feed.rows : []).map(row => [row.sequence, row]));
      for (const row of page.events) bySequence.set(row.sequence, row);
      feed.rows = [...bySequence.values()].sort((a, b) => b.sequence - a.sequence);
      feed.cursor = page.next_before; feed.loaded = true; feed.error = false;
    }).catch(() => {
      if (!valid()) return;
      if (!more && order >= currentOrder) {
        currentOrder = order; current = freshness = null;
        // A denied latest read withdraws the derived data from both feeds.
        const key = decisions ? 'events' : 'decisions';
        pages[key] = { ...feeds()[key], error: true };
      }
      feed.rows = []; feed.cursor = null; feed.loaded = false; feed.error = true;
    }).finally(() => {
      if (feed.pending === pending) feed.pending = null;
      if (valid()) onChange(snapshot());
    });
    feed.pending = pending; feed.morePending = more; onChange(snapshot()); return pending;
  }
  return { clear, load, snapshot, keep };
}
module.exports = { createThreadSummarySession };
