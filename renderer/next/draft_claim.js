'use strict';

const ALREADY_SENDING = 'Sending';
const NOT_SENT = 'Not sent';
// The words changed between Send and the check before it.
const DRAFT_CHANGED = NOT_SENT;
// One draft gives up one message at a time. The claim belongs to the draft, not
// to the box showing it, so a reopened box cannot send the same words again.
function createDraftClaim() {
  let held = null;
  return {
    take() {
      if (held) return null;
      let settle;
      const mine = held = new Promise(resolve => { settle = resolve; });
      return () => { if (held === mine) { held = null; settle(); } };
    },
    settled: () => held || Promise.resolve(),
    get held() { return !!held; },
  };
}
module.exports = { createDraftClaim, ALREADY_SENDING, DRAFT_CHANGED, NOT_SENT };
