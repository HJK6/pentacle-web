'use strict';
const { decodeThreadShow } = require('../../pentacle-chat-core/src/services/threadTimeline.ts');

const RENAME = 'thread_ledger.thread.rename';
const ARCHIVE = 'thread_ledger.thread.archive.v1';
const WAITING = 'A question here still waits for your answer. Answer it first.';
const PROMISED = 'The agent still owes you something it promised here. Delete the thread after that is done.';
const REASONS = {
  thread_pending_reply: 'A message here still waits for its answer. Delete the thread after the answer arrives.',
  thread_question_pending: WAITING, home_discussion_answer_required: WAITING, thread_question_required: WAITING,
  thread_promise_pending: PROMISED, thread_commitment_pending: PROMISED,
  thread_replacement_pending: 'This thread is changing its agent. Try again when that is done.',
  thread_revision_conflict: 'This thread just changed. Check it, then try again.',
  thread_lead_handoff_in_flight: 'This thread is changing its agent. Try again when that is done.',
  thread_accountable_lane_open: 'This thread still has open work. Finish that first.',
  thread_close_unsettled: 'The assistant still has points of this thread to settle. Delete the thread after that is done.',
  thread_show_first: 'The assistant wants to show you the result of this thread first.',
  thread_feedback_pending: 'Your feedback here is not settled yet. Delete the thread after that is done.',
  thread_report_pending: 'A report here still waits for your review.',
  thread_title_invalid: 'Use a name on one line.',
};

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
  const states = new Map();
  const set = (id, state) => { if (state) states.set(id, state); else states.delete(id); onChange(id); };
  async function run(id, state, work, words) {
    if (states.get(id)?.busy) return;
    set(id, { busy: true, ...state });
    let notice;
    try { await work(); } catch (error) { notice = words(refusal(error)); }
    set(id, notice && { notice });
  }
  async function archive(id, expected) {
    const show = decodeThreadShow(await cc.threadShow(namespace, id, 'composite_v2', 'refresh'), id);
    if (!show || show.merged_into !== null) throw new Error('Thread unavailable');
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
        throw { error_code: 'thread_revision_conflict' };
      if (!canArchive(show)) throw { error_code: 'thread_archive_unavailable' };
      frame = { type: ARCHIVE, thread_id: id, request_id: nextId(), expected_revision: show.revision, expected_lead: lead };
      archives.set(id, frame);
    }
    try { await sendChange(cc, namespace, frame); archives.delete(id); }
    catch (error) { if (refusal(error)) archives.delete(id); throw error; }
  }
  return {
    state: id => states.get(id),
    dismiss: id => { if (states.get(id)?.notice) set(id); },
    rename: (id, title) => run(id, { title }, async () => {
      await sendChange(cc, namespace, { type: RENAME, thread_id: id, request_id: nextId(), title });
      await onRenamed(id);
    }, code => code ? REASONS[code] || 'This thread cannot be renamed right now. Nothing changed.'
      : 'Could not confirm the new name. Check the connection and try again.'),
    archive: (id, lead) => run(id, {}, async () => { await archive(id, lead); await onArchived(id); },
      code => code ? REASONS[code] || 'This thread cannot be deleted right now. Nothing changed.'
        : 'Could not confirm that the thread was deleted. Try again to check.'),
  };
}
module.exports = { createThreadManage, canArchive, shownLead, sendChange, refusal };
