'use strict';
const { modelLabel } = require('../chat_presentation');
const { shownLead, sendChange, refusal } = require('./thread_manage');

const REPLACE = 'thread_ledger.thread.replace.v1';
const DISMISS = 'thread_ledger.thread.replace.dismiss.v1';
const RUNNING = ['pausing', 'starting', 'confirming', 'moving', 'closing'];
const REASONS = {
  thread_replacement_unchanged: 'This agent already runs with that choice. Pick another model, account, effort or machine.',
  thread_replacement_pending: 'This thread is already changing its agent.',
  thread_replacement_unavailable: 'The agent of this thread cannot be changed here.',
  thread_revision_conflict: 'The agent of this thread just changed. Close this and check the thread.',
  spawn_catalog_version_conflict: 'The models changed. Open Thread options and choose Change agent again to see the current models.',
};
const text = value => typeof value === 'string' && !!value.trim();

// The short name of a model as the thread shows it: "Astra", "Fable 5".
function agentName(model) {
  const tier = /^gpt-[0-9.]+-([a-z]+)$/.exec(model || '')?.[1];
  return tier ? tier[0].toUpperCase() + tier.slice(1) : text(model) ? modelLabel(model) : '';
}
function readReplacement(show) {
  const row = show?.replacement;
  if (!text(row?.operation_id) || !text(row.state)) return null;
  const state = RUNNING.includes(row.state) ? 'running' : ['failed', 'complete'].includes(row.state) ? row.state : 'desk';
  return { id: row.operation_id, state, elapsed: Number.isFinite(row.elapsed_ms) && row.elapsed_ms > 0 ? row.elapsed_ms : 0,
    name: agentName(row.target?.model), target: row.target, prompt: row.prompt };
}
// While its agent changes, and after another one took over, messages go to the thread itself.
const leadsByThread = show => ['running', 'desk', 'complete'].includes(readReplacement(show)?.state);
const route = show => JSON.stringify([show.chat?.stream_id, show.chat?.generation, show.lead?.stream_id, show.lead?.generation]);
// The conversation has to be opened anew: its composer belongs to an agent that no longer takes messages.
function rerouted(prior, show) {
  return !!prior && !!show && !!(prior.replacement || show.replacement) && show.state === 'open' && route(prior) !== route(show);
}

// The one replacement operation of the daemon for the threads of one signed-in scope.
// Everything after the request is the daemon's: this only shows the state that a show reports.
function createThreadReplace({ cc, namespace, nextId, now, onChange = () => {}, refresh = () => {} }) {
  const threads = new Map();
  const entry = id => { if (!threads.has(id)) threads.set(id, {}); return threads.get(id); };
  // True when there is something new to show.
  function observe(id, show) {
    const own = entry(id), op = readReplacement(show), prior = own.op, before = JSON.stringify([prior?.id, prior?.state, own.lead, own.protocol]);
    // Only the first report sets the clock. A later one can only be late.
    if (op) op.start = Math.min(now() - op.elapsed, prior?.id === op.id ? prior.start : Infinity);
    Object.assign(own, { op, lead: shownLead(show), protocol: show?.replacement_protocol === 'thread_replace_v1' });
    return before !== JSON.stringify([op?.id, op?.state, own.lead, own.protocol]);
  }
  async function request(id, frame) {
    const own = entry(id);
    if (own.busy) return;
    own.busy = true; own.notice = undefined; onChange(id);
    try { await sendChange(cc, namespace, { ...frame, thread_id: id }); }
    finally { own.busy = false; onChange(id); }
    void Promise.resolve(refresh(id)).catch(() => {});
  }
  const words = error => REASONS[refusal(error)] || (refusal(error) ? 'The agent could not be changed. Check the selection and try again.'
    : 'Could not confirm the change. Try again to check.');
  async function control(id, frame) {
    try { await request(id, frame); } catch (error) { entry(id).notice = words(error); onChange(id); }
  }
  function start(id, lead, choice) {
    const { hostId: host, provider, model, effort, catalogVersion, resolutionSource, account, prompt, idempotencyKey } = choice;
    return request(id, { type: REPLACE, request_id: idempotencyKey, expected_lead: lead, ...(text(prompt) && { prompt }),
      target: { host, provider, model, effort, catalog_version: catalogVersion, resolution_source: resolutionSource, ...(account && { account }) } })
      .catch(error => { throw Object.assign(new Error(words(error)), { rejected: !!refusal(error) }); });
  }
  return {
    observe, start,
    // The agent that will answer what is sent during the change.
    waitingFor: id => threads.get(id)?.op?.state === 'running' ? threads.get(id).op.name || 'the new agent' : undefined,
    running: id => threads.get(id)?.op?.state === 'running',
    view(id) {
      const { op, lead, protocol, busy, notice } = threads.get(id) || {};
      const shown = op && op.state !== 'complete' ? op : null;
      if (!protocol && !shown) return null;
      return { id, lead, op: shown, busy: !!busy, notice, canStart: !!protocol && !!lead && !busy,
        start: choice => start(id, lead, choice),
        retry: () => control(id, { type: REPLACE, request_id: nextId(), expected_lead: lead, target: op.target, ...(text(op.prompt) && { prompt: op.prompt }) }),
        dismiss: () => control(id, { type: DISMISS, request_id: nextId(), operation_id: op.id }) };
    },
  };
}
module.exports = { createThreadReplace, agentName, readReplacement, leadsByThread, rerouted };
