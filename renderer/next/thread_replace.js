'use strict';
const { modelLabel } = require('../chat_presentation');
const { shownLead, sendChange, refusal } = require('./thread_manage');

const REPLACE = 'thread_ledger.thread.replace.v1';
const DISMISS = 'thread_ledger.thread.replace.dismiss.v1';
const RUNNING = ['pausing', 'starting', 'confirming', 'moving', 'closing'];
const REASONS = {
  thread_replacement_unchanged: 'Already here.',
  thread_replacement_pending: 'Couldn’t start.',
  thread_replacement_unavailable: 'Couldn’t start.',
  thread_revision_conflict: 'Couldn’t start.',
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
    name: agentName(row.target?.model), target: row.target, prompt: row.prompt, requestId: row.request_id };
}
// While its agent changes, and after another one took over, messages go to the thread itself.
const leadsByThread = show => ['running', 'desk', 'complete'].includes(readReplacement(show)?.state);
const route = show => JSON.stringify([show.chat?.stream_id, show.chat?.generation, show.lead?.stream_id, show.lead?.generation]);
// The conversation has to be opened anew: its composer belongs to an agent that no longer takes messages.
function rerouted(prior, show) {
  return !!prior && !!show && !!(prior.replacement || show.replacement) && show.state === 'open' && route(prior) !== route(show);
}

// Requests to change an agent that the daemon has not shown yet, one per thread. They outlive an opening of the thread,
// so every opening sees the same one.
function createChangeRequests() {
  const open = new Map(), listeners = new Set();
  let reads = 0;
  return {
    get: key => open.get(key),
    set(key, request) { if (request) open.set(key, request); else open.delete(key); for (const listener of [...listeners]) listener(key); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    // Numbers the reads of a thread, to tell one that began after an answer from an earlier one.
    nextRead: () => ++reads,
  };
}

// The daemon's record of the latest change decides what stands in the row. `requests` only bridges the time until the
// daemon shows a request: it goes out with one fixed ID, and asking again repeats exactly that request.
// Words go back to the picker's `prompts` only if they came from there and the request was refused.
function createThreadReplace({ cc, namespace, nextId, now, onChange = () => {}, refresh = () => {}, requests = createChangeRequests(), prompts = new Map() }) {
  const threads = new Map();
  const entry = id => { if (!threads.has(id)) threads.set(id, {}); return threads.get(id); };
  const place = id => JSON.stringify([namespace, id]);
  const words = error => REASONS[refusal(error)] || 'Couldn’t start.';
  const look = id => void Promise.resolve().then(() => refresh(id)).catch(() => {});
  const unsubscribe = requests.subscribe(key => {
    const [scope, id] = JSON.parse(key);
    if (scope !== namespace) return;
    onChange(id);
    // Only the thread itself can say how the change stands, also without an answer.
    const state = requests.get(key)?.state;
    if (state && state !== 'sending') look(id);
  });
  // True when there is something new to show. `read` is the number this show was asked for with.
  function observe(id, show, read = requests.nextRead()) {
    const key = place(id), request = requests.get(key);
    // The daemon has the request. What was read before that answer knows nothing of it.
    if (request?.state === 'accepted' && read < request.after) return false;
    const own = entry(id), op = readReplacement(show), prior = own.op, before = JSON.stringify([prior?.id, prior?.state, own.lead, own.protocol]);
    // Only the first report sets the clock. A later one can only be late.
    if (op) op.start = Math.min(now() - op.elapsed, prior?.id === op.id ? prior.start : Infinity);
    Object.assign(own, { op, lead: shownLead(show), protocol: show?.replacement_protocol === 'thread_replace_v1' });
    if (request && (request.state === 'accepted' || (op?.requestId && op.requestId === request.frame.request_id))) requests.set(key, null);
    return before !== JSON.stringify([op?.id, op?.state, own.lead, own.protocol]);
  }
  async function send(id, request) {
    const key = place(id);
    requests.set(key, { ...request, state: 'sending', start: now() });
    const sent = requests.get(key);
    let end;
    try { await sendChange(cc, namespace, { ...request.frame, thread_id: id }); end = { state: 'accepted', after: requests.nextRead() }; }
    catch (error) { end = refusal(error) ? { state: 'refused', reason: words(error) } : { state: 'unanswered' }; }
    // A show that came first has already told how the change stands.
    if (requests.get(key) !== sent) return;
    if (end.state === 'refused' && !request.repeats && request.frame.prompt) prompts.set(id, request.frame.prompt);
    requests.set(key, { ...sent, ...end });
  }
  const frame = (lead, requestId, prompt, target) => ({ type: REPLACE, request_id: requestId, expected_lead: lead, ...(text(prompt) && { prompt }), target });
  async function dismiss(id, op) {
    const own = entry(id);
    own.busy = true; onChange(id);
    // Putting the same failed change away twice is harmless, so a lost answer leaves the row as it is.
    try { await sendChange(cc, namespace, { type: DISMISS, request_id: nextId(), operation_id: op.id, thread_id: id }); } catch (_) { /* The thread says how it stands. */ }
    finally { own.busy = false; onChange(id); look(id); }
  }
  // What the row says, and what its buttons do. The first that is true wins. Its ID is the change or the request that it
  // is about. A request that `repeats` a failed change is about that change, and goes with it.
  function row(id) {
    const key = place(id), { op, lead, busy } = threads.get(id) || {}, request = requests.get(key);
    if (op?.state === 'running' || op?.state === 'desk') return op;
    if (request?.state === 'sending' || request?.state === 'accepted')
      return { id: request.frame.request_id, state: 'running', name: agentName(request.frame.target.model), start: request.start };
    if (request?.state === 'unanswered') return { id: request.frame.request_id, state: 'unanswered', again: () => send(id, request) };
    const again = op?.state === 'failed' && op.target && (() => send(id, { repeats: op.id, frame: frame(lead, nextId(), op.prompt, op.target) }));
    // A refused choice from the picker is not what the failed change would repeat.
    if (request?.state === 'refused' && (!request.repeats || request.repeats === op?.id))
      return { id: request.repeats || request.frame.request_id, state: 'refused', reason: request.reason,
        dismiss: () => requests.set(key, null), again: request.repeats && again };
    return op?.state === 'failed' ? { ...op, busy, again, dismiss: () => dismiss(id, op) } : null;
  }
  // A button does only what its row says. If that is no longer true, the row is drawn again and nothing goes out.
  const guarded = (id, shown, name) => shown[name] && (() => {
    const current = row(id);
    if (current?.state !== shown.state || current.id !== shown.id || entry(id).busy
      || requests.get(place(id)) !== shown.request) { onChange(id); return undefined; }
    return shown[name]();
  });
  const canStart = id => {
    const { lead, protocol, busy } = threads.get(id) || {}, request = requests.get(place(id));
    return !!protocol && !!lead && !busy && (!request || request.state === 'refused');
  };
  return {
    observe, nextRead: requests.nextRead, destroy: unsubscribe,
    // The agent that will answer what is sent during the change.
    waitingFor: id => threads.get(id)?.op?.state === 'running' ? threads.get(id).op.name || 'the new agent' : undefined,
    running: id => row(id)?.state === 'running',
    view(id) {
      const { lead, protocol } = threads.get(id) || {}, drawn = row(id);
      const shown = drawn && { ...drawn, request: requests.get(place(id)) };
      if (!protocol && !shown) return null;
      return { id, lead, canStart: canStart(id),
        op: shown && { ...shown, again: guarded(id, shown, 'again'), dismiss: guarded(id, shown, 'dismiss') },
        // True when the request went out. The picker keeps nothing of it.
        start(choice) {
          if (!canStart(id)) return false;
          const { hostId: host, provider, model, effort, catalogVersion, resolutionSource, account, prompt, idempotencyKey } = choice;
          prompts.delete(id);
          void send(id, { frame: frame(lead, idempotencyKey, prompt,
            { host, provider, model, effort, catalog_version: catalogVersion, resolution_source: resolutionSource, ...(account && { account }) }) });
          return true;
        } };
    },
  };
}
module.exports = { createThreadReplace, createChangeRequests, agentName, readReplacement, leadsByThread, rerouted };
