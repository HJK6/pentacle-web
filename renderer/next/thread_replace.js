'use strict';
const { modelLabel } = require('../chat_presentation');
const { shownLead, sendChange, refusal } = require('./thread_manage');

const REPLACE = 'thread_ledger.thread.replace.v1';
const DISMISS = 'thread_ledger.thread.replace.dismiss.v1';
const RUNNING = ['pausing', 'starting', 'confirming', 'moving', 'closing'];
const STALE_CATALOG = 'spawn_catalog_version_conflict';
const text = value => typeof value === 'string' && !!value.trim();

// The short name of a model as the thread shows it: "Astra", "Fable 5".
function agentName(model) {
  const tier = /^gpt-[0-9.]+-([a-z]+)$/.exec(model || '')?.[1];
  return tier ? tier[0].toUpperCase() + tier.slice(1) : text(model) ? modelLabel(model) : '';
}
const startFailed = name => name ? `${name} couldn’t start.` : 'Couldn’t start.';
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
    own.busy = true; onChange(id);
    try { await sendChange(cc, namespace, { ...frame, thread_id: id }); }
    finally {
      own.busy = false; onChange(id);
      // Also after a refusal or no answer: the thread itself says how it stands.
      void Promise.resolve(refresh(id)).catch(() => {});
    }
  }
  // Without an answer the change may be on its way.
  function words(code, name) {
    if (!code) return 'Try again.';
    if (code === 'thread_replacement_unchanged') return name ? `${name} is already here.` : 'Already here.';
    return startFailed(name);
  }
  // The row above the composer keeps saying that the change failed, with its Try again. Resolves to the refusal, if any.
  const control = (id, frame) => request(id, frame).then(() => null, refusal);
  function start(id, lead, choice) {
    const { hostId: host, provider, model, effort, catalogVersion, resolutionSource, account, prompt, idempotencyKey } = choice;
    return request(id, { type: REPLACE, request_id: idempotencyKey, expected_lead: lead, ...(text(prompt) && { prompt }),
      target: { host, provider, model, effort, catalog_version: catalogVersion, resolution_source: resolutionSource, ...(account && { account }) } })
      .catch(error => {
        const code = refusal(error);
        throw Object.assign(new Error(words(code, agentName(model))), { rejected: !!code, staleCatalog: code === STALE_CATALOG });
      });
  }
  return {
    observe, start,
    // The agent that will answer what is sent during the change.
    waitingFor: id => threads.get(id)?.op?.state === 'running' ? threads.get(id).op.name || 'the new agent' : undefined,
    running: id => threads.get(id)?.op?.state === 'running',
    view(id) {
      const { op, lead, protocol, busy } = threads.get(id) || {};
      const shown = op && op.state !== 'complete' ? op : null;
      if (!protocol && !shown) return null;
      return { id, lead, op: shown, busy: !!busy, canStart: !!protocol && !!lead && !busy,
        start: choice => start(id, lead, choice),
        // `catalogVersion`: the models changed since the change that failed.
        retry: catalogVersion => control(id, { type: REPLACE, request_id: nextId(), expected_lead: lead,
          target: { ...op.target, ...(catalogVersion && { catalog_version: catalogVersion }) }, ...(text(op.prompt) && { prompt: op.prompt }) }),
        dismiss: () => control(id, { type: DISMISS, request_id: nextId(), operation_id: op.id }) };
    },
  };
}
module.exports = { STALE_CATALOG, createThreadReplace, agentName, startFailed, readReplacement, leadsByThread, rerouted };
