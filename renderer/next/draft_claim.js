'use strict';

const ALREADY_SENDING = 'Sending';
const NOT_SENT = 'Not sent';
// The words changed between Send and the check before it.
const DRAFT_CHANGED = NOT_SENT;

// A tap hides a portion of the draft from the editor, not from the next
// save. Only admission removes it. Consecutive checks finish in tap order.
function createDraftClaim() {
  let held = null;
  const parts = new Set();
  function reserve(text, version, editor) {
    const ahead = held, part = { text, version, editor };
    if (text) parts.add(part);
    let settle;
    const mine = held = new Promise(resolve => { settle = resolve; });
    function release(admitted = true) {
      if (!settle) return '';
      if (admitted) parts.delete(part);
      settle(); settle = null;
      if (held !== mine) return '';
      held = null;
      const returned = words();
      parts.clear();
      return returned;
    }
    return { ahead, release };
  }
  function words(edit) { return [...Array.from(parts, part => part.text), edit].filter(Boolean).join('\n'); }
  return {
    reserve, words, pending: editor => [...parts].filter(part => part.editor === editor),
    take() { return held ? null : reserve().release; },
    settled: () => held || Promise.resolve(),
    get held() { return !!held; },
  };
}
module.exports = { createDraftClaim, ALREADY_SENDING, DRAFT_CHANGED, NOT_SENT };
