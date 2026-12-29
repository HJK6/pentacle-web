'use strict';

const { durableQuestionNotificationId } = require('../durable_question_model');
const { loadingRing } = require('./chat_status');
const { parseMarkdown } = require('../../pentacle-chat-core/src/services/markdown.ts');

const plainText = tokens => tokens.map(token => token.value ?? (token.children ? plainText(token.children) : ' ')).join('');

function planHeading(markdown) {
  const first = parseMarkdown(markdown)[0];
  return first?.type === 'heading' ? plainText(first.children).trim() : '';
}

async function revisionOf(markdown, subtle) {
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(markdown));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// The plans behind decision cards. Every list and notification names only a plan's revision. Its words come
// from one read of the open question, and that read is also the proof an answer needs: it must return this
// question, this notification and exactly the revision on the card. `changed` hears each new state.
function createQuestionPlans({ cc, env, changed }) {
  const held = new Map();
  const carries = item => !!item?.card?.plan;
  const keyOf = item => JSON.stringify([item.id, durableQuestionNotificationId(item.notification), item.card.plan.revision]);

  function stateOf(item) {
    const key = keyOf(item);
    if (held.get(item.id)?.key !== key) held.set(item.id, { key, phase: 'idle', ticket: 0, running: null, plan: null, heading: '', message: '' });
    return held.get(item.id);
  }

  async function fetchPlan(item) {
    const scope = await cc.threadScopeGet();
    const requestId = env.crypto.randomUUID();
    const reply = await cc.threadQuestion(scope.namespace, item.id, requestId);
    const question = reply?.question, plan = question?.envelope?.card?.plan;
    if (reply?.type !== 'prompt.status.ok' || reply.request_id !== requestId || question?.state !== 'open'
      || question.question_id !== item.id || question.notification_id !== durableQuestionNotificationId(item.notification)
      || plan?.revision !== item.card.plan.revision || typeof plan.markdown !== 'string'
      || await revisionOf(plan.markdown, env.crypto.subtle) !== plan.revision
      || (await cc.threadScopeGet()).namespace !== scope.namespace) throw new Error('plan refused');
    return { revision: plan.revision, markdown: plan.markdown, threadId: question.current_thread_id };
  }

  // The newest read decides. With `keep`, what was proved before stays usable while this one runs.
  // Resolves to the plan, or null when it was refused or a newer read took over.
  async function read(item, { keep = false } = {}) {
    const state = stateOf(item);
    const ticket = ++state.ticket;
    if (!keep || state.phase !== 'ready') { state.phase = 'reading'; changed(item.id); }
    let plan = null;
    state.running = ticket;
    try { plan = await fetchPlan(item); } catch (_) { /* any failure closes the answers */ }
    if (state.running === ticket) state.running = null;
    if (held.get(item.id) !== state || state.ticket !== ticket) return null;
    if (plan && state.plan?.revision !== plan.revision) state.heading = planHeading(plan.markdown);
    Object.assign(state, { plan, phase: plan ? 'ready' : 'failed', message: '' });
    changed(item.id);
    return plan;
  }

  return {
    carries,
    read,
    state: stateOf,
    // Looks again where nothing waits for the result. The newest read, if it still runs, is enough: an answer
    // on its way out may wait for it.
    look(item) { const state = stateOf(item); if (state.running !== state.ticket) void read(item, { keep: true }); },
    // A renewed connection: no earlier proof counts, also for a card that is not drawn now.
    expire() { for (const state of held.values()) Object.assign(state, { ticket: state.ticket + 1, phase: 'idle', plan: null, heading: '' }); },
    want(item) { if (stateOf(item).phase === 'idle') void read(item); },
    // The service refused this revision. Only a new read, asked for on the card, opens the answers again.
    refuse(item, message) {
      const state = stateOf(item);
      Object.assign(state, { ticket: state.ticket + 1, plan: null, phase: 'failed', message });
      changed(item.id);
    },
    forget(open) { for (const id of held.keys()) if (!open.has(id)) held.delete(id); },
  };
}

// The row on the card that opens the plan, a ring while it is read, and what stands in the way of it: always
// Try again, and `message` where the answer was not sent or the question is not here any more.
function mountPlanRow({ make, icon, doc, parent, state, onOpen, onRetry }) {
  const box = make(doc, 'div', 'nq-plan', parent);
  const open = make(doc, 'button', 'nq-plan-open', box);
  open.type = 'button';
  make(doc, 'span', 'nq-plan-icon', open).append(icon(doc, 'report', 16));
  const words = make(doc, 'span', 'nq-plan-words', open);
  make(doc, 'b', '', words, 'Read full plan');
  const heading = make(doc, 'span', 'nq-plan-heading', words);
  make(doc, 'span', 'nq-plan-go', open, 'Open').setAttribute('aria-hidden', 'true');
  const ring = loadingRing(doc, 'Checking the plan…');
  let problem = null;
  open.addEventListener('click', onOpen);
  return function paint() {
    const { phase, heading: title, message } = state();
    open.dataset.paintDisabled = String(phase !== 'ready');
    heading.textContent = phase === 'ready' ? title : '';
    heading.hidden = !heading.textContent;
    if (phase === 'ready' || phase === 'failed') ring.remove(); else if (!ring.isConnected) words.append(ring);
    if (phase !== 'failed') { problem?.remove(); problem = null; return; }
    if (!problem) {
      problem = make(doc, 'div', 'nq-plan-problem', box);
      problem.setAttribute('role', 'status');
      make(doc, 'span', '', problem);
      const retry = make(doc, 'button', 'next-question-retry', problem, 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', onRetry);
    }
    problem.firstChild.textContent = message;
    problem.firstChild.hidden = !message;
  };
}

module.exports = { createQuestionPlans, mountPlanRow };
