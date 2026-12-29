'use strict';

// The authorized thread may contain successor receipts absent from the
// original agent stream. Never add them to its stored or standalone Chat.
function withPromiseReceipts(detail, thread, receipts) {
  if (!detail || !Array.isArray(receipts) || !receipts.length) return detail;
  const items = [...(detail.transcriptItems || [])];
  const seen = new Set(items.map(item => item.messageId));
  for (const row of receipts) {
    const messageId = 'publication:' + row?.publication_key;
    if (row?.thread_id !== thread || !row.publication_key || !row.text || seen.has(messageId)) continue;
    seen.add(messageId);
    const receipt = { id:'thread-receipt:' + row.publication_key, messageId, timestamp:row.timestamp,
      timestampLabel:'', label:'', text:row.text, kind:'ASSIST_TEXT', isUser:false, threadAuthor:row.author,
      tone:'assistant', displayRule:'bubble:assistant', eventCase:'assistant-message', provider:'', source:'' };
    const index = items.findIndex(item => Date.parse(item.timestamp) > Date.parse(row.timestamp));
    items.splice(index < 0 ? items.length : index, 0, receipt);
  }
  return { ...detail, transcriptItems:items };
}
module.exports = { withPromiseReceipts };
