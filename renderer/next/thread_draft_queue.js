'use strict';

const { createDraftClaim } = require('./draft_claim');

// Serializes an originating profile's drafts across unmounts. Failed text is
// retained in memory under its exact namespace/thread until saved or reload;
// it is never exposed to a different namespace.
const queues = new Map();
function createThreadDraftQueue({ namespace, outbox } = {}) {
  if (typeof namespace !== 'string' || !namespace || !outbox) throw new TypeError('Draft queue dependencies required');
  let threads = queues.get(namespace);
  if (!threads) { threads = new Map(); queues.set(namespace, threads); }
  const own = new Set();
  function item(threadId) {
    if (typeof threadId !== 'string' || !threadId) throw new TypeError('Thread ID required');
    let value = threads.get(threadId);
    if (!value) { value = { tail: Promise.resolve(), sequence: 0, edit: null, failed: false, claim: createDraftClaim() }; threads.set(threadId, value); }
    return value;
  }
  function save(threadId, text, resumeId, images, superseded, missing, ahead = []) {
    if (typeof text !== 'string') throw new TypeError('Draft text required');
    const value = item(threadId), sequence = ++value.sequence, parts = [];
    value.edit = { text, parts, ...(resumeId && {resumeId}), ...(images?.length && {attachments: images}), ...(missing?.length && {missing}) };
    // Skip obsolete edits still waiting behind a write. The editor pins the
    // revision captured by Send even if another draft has already begun.
    const work = value.tail.catch(() => {}).then(async () => {
      if (superseded?.()) return;
      // Earlier revisions are ahead of us on this same queue.
      for (const part of ahead) parts.push({ text: part.text, version: await part.version?.catch(() => null) });
      return outbox.saveDraft(threadId, text, resumeId, images, missing, parts);
    });
    value.tail = work; own.add(work);
    work.then(() => { if (value.sequence === sequence) { value.failed = false; value.edit = null; } },
      () => { if (value.sequence === sequence) value.failed = true; }).finally(() => own.delete(work));
    return work;
  }
  async function load(threadId, readOutbox) {
    const value = item(threadId);
    for (;;) {
      const observed = value.tail;
      try { await observed; } catch (_) {}
      // A scoped read must still revalidate authorization even when a failed
      // write left a recoverable in-memory edit.
      const persisted = await readOutbox.readDraftSnapshot(threadId);
      if (observed !== value.tail) continue;
      if (value.failed) {
        const { parts, ...edit } = value.edit, before = [];
        for (const part of parts) {
          if (!part.version || !await readOutbox.draftOwner(threadId, part.version)) before.push(part.text);
        }
        if (observed !== value.tail) continue;
        return { ...edit, text: [...before, edit.text].filter(Boolean).join('\n'), version: 0, failed: true };
      }
      return { ...persisted, failed: false };
    }
  }
  const claim = threadId => item(threadId).claim;
  // A message still on its way takes its words out of the draft when it leaves.
  async function close(sending) { await sending; await Promise.allSettled([...own]); outbox.invalidate(); }
  return { save, load, claim, close };
}
// Detach revoked edits without cancelling an already accepted store write.
function discardThreadDrafts(namespace) { queues.delete(namespace); }
module.exports = { createThreadDraftQueue, discardThreadDrafts };
