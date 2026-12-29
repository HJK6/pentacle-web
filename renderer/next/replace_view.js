'use strict';
const { mountNewChatForm } = require('./new_chat');
const { createDictation } = require('./question_dictation');
const { loadingRing } = require('./chat_status');
const { STALE_CATALOG, agentName, startFailed } = require('./thread_replace');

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
  const again = make('button', 'thread-replace-again'); again.textContent = 'Try again';
  const dismiss = make('button', 'thread-replace-dismiss', 'Cancel handoff'); dismiss.textContent = '×'; dismiss.removeAttribute('title');
  row.append(ring, label, time, again, dismiss);
  composer.before(row);
  let model = null, timer = null, modal = null;
  again.onclick = async () => {
    const source = model;
    if (await source?.retry() !== STALE_CATALOG) return;
    const version = await catalogVersion().catch(() => '');
    if (version && model?.id === source.id && model.op?.id === source.op.id) void model.retry(version);
  };
  dismiss.onclick = () => void model?.dismiss();

  async function catalogVersion() {
    const { catalog } = await choices();
    return (catalog?.catalog || catalog)?.catalog_version;
  }
  function sentence({ state, name }) {
    if (state === 'running') return name ? 'Starting ' + name : 'Starting';
    if (state === 'desk') return 'Change not finished';
    const lead = agent(model.lead), here = lead?.alive && agentName(lead.model);
    return startFailed(name) + (here ? ` ${here} is still here.` : '');
  }
  function paint() {
    env.clearTimeout(timer);
    const op = model?.op, shown = !!op && visible(), failed = op?.state === 'failed';
    row.hidden = !shown;
    card.classList.toggle('thread-replacing', shown);
    button.hidden = !model || !visible(); button.disabled = !model?.canStart;
    if (!shown) return;
    const running = op.state === 'running', words = sentence(op);
    if (label.textContent !== words) label.textContent = words;
    ring.hidden = time.hidden = !running;
    again.hidden = !failed || !op.target; dismiss.hidden = !failed;
    again.disabled = dismiss.disabled = model.busy;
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
    const body = make('div', 'thread-replace-body');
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
    await fill(source, own, body);
  }
  async function fill(source, own, body) {
    body.replaceChildren(loadingRing(doc, 'Loading models…'));
    try {
      const options = await choices();
      if (modal !== own) return;
      const lead = agent(source.lead), effort = lead?.effort || '';
      const from = [agentName(lead?.model), effort && effort[0].toUpperCase() + effort.slice(1)].filter(Boolean).join(' · ');
      own.form = mountNewChatForm(body, { ...options, thread: true, localHostId: lead?.host || options.localHostId,
        replace: { from, name: agentName, prompt: { value: prompts.get(source.id), onDraft: value => prompts.set(source.id, value),
          dictation: createDictation({ env, cc: media, recorderOptions }) } },
        async spawn(choice) {
          // The models changed since the picker opened: the same choice again needs their current version.
          if (own.staleCatalog) {
            own.catalogVersion = await catalogVersion();
            own.staleCatalog = false;
          }
          try { await source.start(own.catalogVersion ? { ...choice, catalogVersion: own.catalogVersion } : choice); }
          catch (error) { own.staleCatalog = !!error.staleCatalog; throw error; }
          prompts.delete(source.id);
          return { ok: true };
        },
        onAdmitted() { if (modal === own) close(); } });
    } catch {
      if (modal !== own) return;
      const again = make('button', ''); again.textContent = 'Try again';
      again.onclick = () => { void fill(source, own, body); };
      body.replaceChildren(again);
    }
  }
  button.onclick = event => { event.stopPropagation(); void open(); };
  return { close, paint,
    update(next) {
      model = next || null;
      if (modal && (!model || modal.id !== model.id || modal.lead?.stream_id !== model.lead?.stream_id
        || modal.lead?.generation !== model.lead?.generation || !model.canStart && !model.busy)) close(false);
      paint();
    },
    destroy() { env.clearTimeout(timer); close(false); row.remove(); button.remove(); card.classList.remove('thread-replacing'); } };
}
module.exports = { mountReplaceView };
