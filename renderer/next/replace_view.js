'use strict';
const { mountNewChatForm } = require('./new_chat');
const { createDictation } = require('./question_dictation');
const { loadingRing } = require('./chat_status');
const { agentName } = require('./thread_replace');

const SWAP = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 5v5h-5"/><path d="M18.4 15a7 7 0 1 1-.5-7.2L19 10"/></svg>';

function clock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map(part => String(part).padStart(2, '0')).join(':');
}

// Change agent in Thread options, its picker, and the one row above the composer that says how the change stands.
// `choices` loads what New thread offers, `agent` describes a lead: { model, effort, host, alive }.
function mountReplaceView({ card, head, composer, choices, agent = () => null, media, recorderOptions, prompts = new Map(), visible = () => true }) {
  const doc = card.ownerDocument, env = doc.defaultView;
  const make = (tag, cls, label) => {
    const el = doc.createElement(tag); el.className = cls;
    if (tag === 'button') { el.type = 'button'; if (label) { el.title = label; el.setAttribute('aria-label', label); } }
    return el;
  };
  const button = make('button', 'thread-replace-button', 'Change agent');
  button.innerHTML = SWAP;
  button.append('Change agent');
  button.setAttribute('role', 'menuitem');
  button.tabIndex = -1;
  button.hidden = true;
  head.querySelector('.thread-options-menu').prepend(button);
  const row = make('div', 'next-working thread-replace'); row.hidden = true;
  const ring = make('i', 'next-ring'); ring.setAttribute('aria-hidden', 'true');
  const label = make('span', 'thread-replace-label'); label.setAttribute('role', 'status');
  const time = make('span', 'next-working-time'); time.setAttribute('aria-hidden', 'true');
  row.append(ring, label, time);
  composer.before(row);
  let model = null, timer = null, modal = null, again, dismiss, about;
  // Each change gets buttons of its own, so a press that began on one never ends on the next.
  function renewButtons() {
    again?.remove(); dismiss?.remove();
    about = model.op.id;
    again = make('button', 'thread-replace-again'); again.textContent = 'Try again';
    dismiss = make('button', 'thread-replace-dismiss', 'Cancel handoff'); dismiss.textContent = '×';
    again.onclick = () => void model?.op?.again?.();
    dismiss.onclick = () => void model?.op?.dismiss?.();
    row.append(again, dismiss);
  }

  function sentence({ state, name, reason }) {
    if (state === 'refused') return reason;
    if (state === 'unanswered') return 'Try again.';
    if (state === 'running') return 'Starting ' + (name || 'a new agent');
    if (state === 'desk') return 'Change not finished';
    const lead = agent(model.lead), here = lead?.alive && agentName(lead.model);
    return `${name || 'The new agent'} couldn’t start.` + (here ? ` ${here} is still here.` : '');
  }
  function paint() {
    env.clearTimeout(timer);
    const op = model?.op, shown = !!op && visible();
    row.hidden = !shown;
    card.classList.toggle('thread-replacing', shown);
    button.hidden = !model || !visible(); button.disabled = !model?.canStart;
    if (!shown) return;
    if (!again || about !== op.id) renewButtons();
    const running = op.state === 'running', words = sentence(op);
    if (label.textContent !== words) label.textContent = words;
    ring.hidden = time.hidden = !running;
    again.hidden = !op.again; dismiss.hidden = !op.dismiss;
    again.disabled = dismiss.disabled = !!op.busy;
    if (!running) return;
    time.textContent = clock(env.performance.now() - op.start);
    timer = env.setTimeout(paint, 1000);
  }
  function close(restore = true) {
    if (!modal) return;
    const { dialog, form } = modal;
    modal = null;
    form?.destroy();
    dialog.close?.(); dialog.remove();
    if (restore && button.isConnected && !button.hidden) head.querySelector('.thread-options').focus();
  }
  async function open() {
    if (modal || !model?.canStart || !visible()) return;
    const source = model, dialog = make('dialog', 'thread-replace-picker');
    dialog.setAttribute('aria-label', 'Swap model');
    const x = make('button', 'icon-button thread-replace-close', 'Close'); x.textContent = '×'; x.onclick = () => close();
    const body = make('div', 'thread-replace-body'); body.append(loadingRing(doc, 'Loading models…'));
    dialog.append(x, body);
    card.append(dialog);
    const own = modal = { dialog, id: source.id, lead: source.lead };
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('click', event => {
      event.stopPropagation();
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
    });
    dialog.showModal();
    try {
      const options = await choices();
      if (modal !== own) return;
      const lead = agent(source.lead), effort = lead?.effort || '';
      const from = [agentName(lead?.model), effort && effort[0].toUpperCase() + effort.slice(1)].filter(Boolean).join(' · ');
      own.form = mountNewChatForm(body, { ...options, thread: true, localHostId: lead?.host || options.localHostId,
        replace: { from, name: agentName, prompt: { value: prompts.get(source.id), onDraft: value => prompts.set(source.id, value),
          dictation: createDictation({ env, cc: media, recorderOptions }) } },
        // From here on the thread shows how the change goes on.
        async spawn(choice) {
          if (modal === own && model?.id === source.id && model.start(choice)) close();
          return { ok: true };
        } });
    } catch (_) {
      if (modal === own) body.textContent = 'Unable to load models';
    }
  }
  button.onclick = event => { event.stopPropagation(); void open(); };
  return { close, paint,
    update(next) {
      model = next || null;
      if (modal && (!model || modal.id !== model.id || modal.lead?.stream_id !== model.lead?.stream_id
        || modal.lead?.generation !== model.lead?.generation || !model.canStart)) close(false);
      paint();
    },
    destroy() { env.clearTimeout(timer); close(false); row.remove(); button.remove(); card.classList.remove('thread-replacing'); } };
}
module.exports = { mountReplaceView };
