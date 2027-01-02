'use strict';

// The comment store of each open design review, read from the daemon by the review's reserved id
// (`design-review-<question_id>`) and owned by Questions beside the report rows. Comment mode is offered
// only while the latest list reply carries the proof object for exactly this question and revision with the
// review open; any error, or a reply without it (an older daemon), drops what was shown and leaves the review
// with today's whole-design feedback. docs/typed_question_cards.md § Design review comments.

const { createDraft } = require('./design_comments');

const NOT_SAVED = 'Not saved.', GONE = 'No longer here.';
// What the daemon refuses for good. Anything else is NOT_SAVED, which the panel shows with Try again.
const refusals = {
  design_view_unknown: GONE,
  design_pin_gone: 'Not saved. Pin deleted.',
  design_pins_full: 'No more pins.',
  design_review_closed: 'Not saved. Review closed.',
  design_review_operator_only: GONE,
  design_review_unavailable: GONE,
  asset_not_found: GONE,
};
// A read that got no answer is tried again on its own; after a save, Send and Approve wait for it.
const RETRY_MS = 3000;

const assetIdFor = questionId => 'design-review-' + questionId;
const codeOf = value => value?.error_code || value?.error || value?.message || '';
// The daemon refuses by a snake_case code, also through the IPC bridge's `error`; a timeout, a lost
// connection or no reply at all says nothing about whether the write landed.
const refusedBy = code => /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(code) && code !== 'timed_out';

function createDesignComments({ cc, retryMs = RETRY_MS }) {
  const entries = new Map();

  function changed(entry) {
    for (const listener of [...entry.listeners]) {
      try { listener(); } catch (_) {}
    }
  }

  // Reads run one at a time; each one asked for is answered by a read that starts after it was asked, so a
  // read already on its way when a save lands never stands for the list after the save. Resolves to whether
  // that read proved the store.
  function load(entry) {
    const ask = ++entry.asked;
    const done = new Promise(resolve => entry.waiters.push({ ask, resolve }));
    if (!entry.reading) void read(entry);
    return done;
  }

  async function read(entry) {
    entry.reading = true;
    while (entry.covered < entry.asked) {
      const covers = entry.asked;
      let proven = false, lost = false;
      try {
        const reply = await cc.assetCommentsList?.({ asset_id: entry.asset_id });
        lost = reply?.ok === false && !Object.hasOwn(refusals, codeOf(reply));
        const proof = reply?.design_review;
        proven = !!reply && reply.ok !== false && Array.isArray(reply.comments) && proof?.schema_version === 1
          && proof.question_id === entry.id && proof.revision_id === entry.revision_id;
        if (proven) {
          entry.comments = reply.comments;
          entry.open = proof.open === true;
          entry.state = 'ready';
          entry.proven = covers;
          clearTimeout(entry.retry);
          entry.retry = null;
        }
      } catch (error) { lost = !Object.hasOwn(refusals, codeOf(error)); }
      if (!proven) {
        // Nothing stale stays on screen or in the count.
        entry.state = 'off';
        entry.comments = [];
        entry.open = false;
        if ((lost || !reflected(entry)) && !entry.retry) {
          entry.retry = setTimeout(() => { entry.retry = null; void load(entry); }, retryMs);
          entry.retry.unref?.();
        }
      }
      entry.covered = covers;
      entry.waiters = entry.waiters.filter(waiter => waiter.ask > covers || (waiter.resolve(proven), false));
      changed(entry);
    }
    entry.reading = false;
  }

  // Every write is shown by a proven read that started after it settled.
  const reflected = entry => entry.proven >= entry.wrote;

  // Writes run one at a time per review, and `saving` holds Send and Approve until the last one settles and
  // a read after it has shown its result. Each resolves to { comment } or, refused or lost, { comment: null,
  // code } with `error` set: `code` names a refusal the daemon gave, '' an outcome not known (no reply).
  function write(entry, method, fields) {
    const previous = entry.writing || Promise.resolve();
    entry.saving += 1;
    entry.error = '';
    changed(entry);
    const pending = previous.then(async () => {
      try {
        const reply = await cc[method]?.({ asset_id: entry.asset_id, ...fields });
        if (!reply || reply.ok === false || !reply.comment) throw reply || Error('no reply');
        return { comment: reply.comment, code: '' };
      } catch (error) {
        const code = codeOf(error);
        entry.error = Object.hasOwn(refusals, code) ? refusals[code] : NOT_SAVED;
        if (code === 'design_review_closed') entry.open = false;
        return { comment: null, code: refusedBy(code) ? code : '' };
      } finally {
        entry.wrote = entry.asked + 1;
        await load(entry);
      }
    }).finally(() => {
      entry.saving -= 1;
      if (entry.writing === pending) entry.writing = null;
      changed(entry);
    });
    entry.writing = pending;
    return pending;
  }

  function handle(entry) {
    return {
      id: entry.id,
      assetId: entry.asset_id,
      revisionId: entry.revision_id,
      // Comment mode needs the latest read to have proven this review open.
      ready: () => entry.state === 'ready' && entry.open,
      state: () => entry.state,
      open: () => entry.open,
      comments: () => entry.comments,
      saving: () => entry.saving > 0 || !reflected(entry),
      error: () => entry.error,
      clearError() { entry.error = ''; },
      reload: () => load(entry),
      // What is being written outlives the panel: the review opened again shows it again.
      held: entry.held,
      // A new pin at a place, a comment added to a pin, or one on the whole design.
      addPin: (anchor, body, clientRef) => write(entry, 'assetCommentAdd', { block_id: 'new', anchor, body, client_ref: clientRef }),
      addTo: (blockId, body, clientRef) => write(entry, 'assetCommentAdd', { block_id: blockId, body, client_ref: clientRef }),
      addWhole: (body, clientRef) => write(entry, 'assetCommentAdd', { section_id: 'design', block_id: 'whole', body, client_ref: clientRef }),
      edit: (commentId, body) => write(entry, 'assetCommentEdit', { comment_id: commentId, body }),
      remove: commentId => write(entry, 'assetCommentDelete', { comment_id: commentId }),
      subscribe(listener) {
        entry.listeners.add(listener);
        return () => entry.listeners.delete(listener);
      },
    };
  }

  return {
    // The store of one review, kept per question and revision: nothing from one review shows in another.
    for(review) {
      if (!review?.id || !review.revision_id) return null;
      const key = JSON.stringify([review.id, review.revision_id]);
      let entry = entries.get(key);
      if (!entry) {
        entry = { id: review.id, revision_id: review.revision_id, asset_id: assetIdFor(review.id), state: 'loading',
          open: false, comments: [], saving: 0, error: '', asked: 0, covered: 0, proven: 0, wrote: 0, reading: false,
          waiters: [], retry: null, writing: null, listeners: new Set(),
          held: { draft: createDraft(), active: null, unsettled: null } };
        entries.set(key, entry);
        void load(entry);
      }
      return handle(entry);
    },
    // design_review.update names the review that changed; a reconnect reads every store again.
    frame(frame) {
      if (frame?.type === '__reconnect' || frame?.connected === true) {
        for (const entry of entries.values()) void load(entry);
        return;
      }
      if (frame?.type !== 'design_review.update') return;
      for (const entry of entries.values()) {
        if (entry.id === frame.question_id && entry.asset_id === frame.asset_id) void load(entry);
      }
    },
  };
}

module.exports = { GONE, NOT_SAVED, assetIdFor, createDesignComments, refusals };
