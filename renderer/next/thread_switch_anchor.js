'use strict';
const { nativeSourceId } = require('./thread_sources');
const { threadChatEntryKey } = require('./chat');

// Native and ledger DOM keys differ. Map only a unique authorized source; no
// words or timestamp heuristic can establish that two messages are the same.
function ledgerPosition(history, anchor) {
  if (anchor?.pinned) return { pinned: true };
  if (!Array.isArray(history)) return null;
  // Completing the change can remount the ledger composer a second time.
  if (anchor?.key) {
    const rows = history.filter(row => !row.sourceMissing && !row.local && JSON.stringify(['', threadChatEntryKey(row)]) === anchor.key);
    return rows.length === 1 ? anchor : null;
  }
  if (!anchor?.item || typeof anchor.stream !== 'string') return null;
  const matches = history.filter(row => !row.sourceMissing && !row.local && nativeSourceId([anchor.item], anchor.stream, {
    subject_kind: row.subjectKind, subject_stream: row.subjectStream, subject_id: row.subjectId,
  }) === anchor.item.id);
  if (matches.length !== 1) return null;
  return { top: anchor.top, offset: anchor.offset, pinned: false, key: JSON.stringify(['', threadChatEntryKey(matches[0])]) };
}
module.exports = { ledgerPosition };
