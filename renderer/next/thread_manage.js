'use strict';
const { decodeThreadShow } = require('../../pentacle-chat-core/src/services/threadTimeline.ts');

const RENAME = 'thread_ledger.thread.rename';
const ARCHIVE = 'thread_ledger.thread.archive.v1';
// What a person has to do first. Any other refusal of Delete says only that nothing was deleted.
const ANSWER = 'Answer the open question first', NO_OFFER = 'thread_archive_unavailable', CONFLICT = 'thread_revision_conflict';
const FIRST = {
  thread_question_pending: ANSWER, home_discussion_answer_required: ANSWER, thread_question_required: ANSWER,
  thread_report_pending: 'Review the open report first',
  thread_accountable_lane_open: 'Work is still open',
};
// A notice is { text, again }: `again(item, ask)` repeats the change on what the header shows now, or asks before Delete.
// Without a code nobody knows whether it changed, so only Try again stands there. A thread that changed since the
// person confirmed is never deleted without a new question.
function notDeleted(code) {
  if (FIRST[code]) return { text: FIRST[code] };
  if (code === NO_OFFER) return { text: 'Not deleted' };
  return { text: code ? 'Not deleted' : '', again: async (item, ask) => { if (code === CONFLICT || await item.changed()) ask(); else await item.remove(); } };
}
function notRenamed(code, title) {
  if (code === 'thread_title_invalid') return { text: 'Use a name on one line' };
  return { text: code ? 'Not renamed' : '', again: item => item.rename(title) };
}

function canArchive(show) {
  return show?.archive_protocol === 'thread_archive_v1' && show.state !== 'finished' && show.merged_into === null;
}
function shownLead(show) {
  const lead = show?.lead;
  return typeof lead?.stream_id === 'string' && typeof lead.generation === 'string'
    ? { stream_id: lead.stream_id, generation: lead.generation } : null;
}
// A refusal proves that nothing changed. Anything else leaves the result open.
function refusal(error) {
  const code = error?.error_code;
  return typeof code === 'string' && !['internal_error', 'thread_ledger_unavailable'].includes(code) ? code : null;
}
async function sendChange(cc, namespace, frame) {
  const reply = await cc.threadChange(namespace, frame);
  if (reply?.type === frame.type + '.ok' && reply.thread_id === frame.thread_id && reply.request_id === frame.request_id) return;
  if (reply?.type === frame.type + '.error' && reply.request_id === frame.request_id) throw reply;
  throw new Error('Thread change unconfirmed');
}

// Rename and Delete for the threads of one signed-in scope. Delete archives: the daemon finishes
// the thread, keeps its history and closes the agent only if it has no other work.
// `archives` keeps a request without an answer, so asking again repeats exactly that request
// while the thread is unchanged.
function createThreadManage({ cc, namespace, nextId, archives = new Map(), onChange = () => {}, onRenamed = () => {}, onArchived = () => {} }) {
  const states = new Map(), confirmed = new Map();
  const set = (id, state) => { if (state) states.set(id, state); else states.delete(id); onChange(id); };
  async function run(id, state, work, words) {
    if (states.get(id)?.busy) return;
    set(id, { busy: true, ...state });
    let notice;
    try { await work(); } catch (error) { notice = words(refusal(error)); }
    set(id, notice && { notice });
  }
  async function read(id) {
    const show = decodeThreadShow(await cc.threadShow(namespace, id, 'composite_v2', 'refresh'), id);
    if (!show || show.merged_into !== null) throw new Error('Thread unavailable');
    return show;
  }
  // The thread is not the one the last Delete was confirmed for. Unread, nobody knows, so the person is asked.
  async function changed(id) {
    const last = confirmed.get(id);
    if (!last) return false;
    try {
      const show = await read(id), lead = shownLead(show);
      return show.state !== 'finished' && (show.revision !== last.revision
        || lead?.stream_id !== last.lead?.stream_id || lead?.generation !== last.lead?.generation);
    } catch (_) { return true; }
  }
  async function archive(id, expected) {
    const show = await read(id);
    const lead = shownLead(show);
    let frame = archives.get(id);
    // Repeat only while the thread is still as it was. One that was reopened since gets a new request.
    if (frame && (show.state === 'finished' || show.revision !== frame.expected_revision
      || lead?.stream_id !== frame.expected_lead?.stream_id || lead?.generation !== frame.expected_lead?.generation)) {
      archives.delete(id);
      frame = undefined;
    }
    if (show.state === 'finished') return;
    if (!frame) {
      if (!show.revision || lead?.stream_id !== expected?.stream_id || lead?.generation !== expected?.generation)
        throw { error_code: CONFLICT };
      if (!canArchive(show)) throw { error_code: NO_OFFER };
      frame = { type: ARCHIVE, thread_id: id, request_id: nextId(), expected_revision: show.revision, expected_lead: lead };
      archives.set(id, frame);
    }
    confirmed.set(id, { revision: frame.expected_revision, lead: frame.expected_lead });
    try { await sendChange(cc, namespace, frame); archives.delete(id); }
    catch (error) { if (refusal(error)) archives.delete(id); throw error; }
  }
  return {
    state: id => states.get(id),
    changed,
    dismiss: id => { if (states.get(id)?.notice) set(id); },
    rename: (id, title) => run(id, { title }, async () => {
      await sendChange(cc, namespace, { type: RENAME, thread_id: id, request_id: nextId(), title });
      await onRenamed(id);
    }, code => notRenamed(code, title)),
    archive: (id, lead) => run(id, {}, async () => { await archive(id, lead); await onArchived(id); }, notDeleted),
  };
}
module.exports = { createThreadManage, canArchive, shownLead, sendChange, refusal };
