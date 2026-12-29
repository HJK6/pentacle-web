'use strict';

const { questionSnoozeSupported } = require('../../pentacle-chat-core/src/services/questionSnooze.ts');

function createQuestionLater({ document, cc, redraw, onSnoozed, isBusy = () => false, now = () => Date.now() }) {
  const states = new Map();

  // `again` repeats the snooze that failed.
  function stateFor(id) {
    if (!states.has(id)) states.set(id, { open: false, picking: false, pick: '', sending: false, again: null });
    return states.get(id);
  }

  const offered = item => !!item.id && questionSnoozeSupported(item.notification?.question) && typeof cc.promptSnooze === 'function';

  function button(parent, label, activate) {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'next-question-retry';
    control.textContent = label;
    control.addEventListener('click', activate);
    parent.appendChild(control);
    return control;
  }

  function setDisabled(control, disabled) {
    control.dataset.laterDisabled = String(disabled);
    control.disabled = disabled;
  }

  async function snooze(item, until) {
    const state = stateFor(item.id);
    if (state.sending || isBusy(item.id)) return;
    state.sending = true;
    state.again = null;
    redraw();
    try {
      const result = await cc.promptSnooze({ question_id: item.id, until });
      if (!result?.ok) throw new Error(result?.error || 'snooze refused');
      state.open = false;
      onSnoozed?.(item, until);
    } catch {
      state.again = () => { void snooze(item, until); };
    } finally {
      state.sending = false;
      redraw();
    }
  }

  function mountAgain(parent, state) {
    if (state.again) setDisabled(button(parent, 'Try again', state.again), state.sending);
  }

  // Any card but an action card: Later opens the same choices the action card shows in its row.
  function mount(form, actions, item, isLater) {
    if (!offered(item)) return;
    const state = stateFor(item.id);
    const later = button(actions, 'Later', () => {
      if (isBusy(item.id)) return;
      state.open = !state.open;
      state.again = null;
      redraw();
    });
    later.setAttribute('aria-expanded', String(state.open));
    setDisabled(later, state.sending);
    if (isLater) mountBringBack(actions, item);
    if (!state.open && !state.again) return;
    const panel = document.createElement('div');
    panel.className = 'next-question-later';
    form.appendChild(panel);
    if (state.open) mountChoices(panel, item, state);
    mountAgain(panel, state);
  }

  function laterChoices() {
    const at = new Date(now());
    const choices = [{ label: 'In 1 hour', at: new Date(at.getTime() + 60 * 60 * 1000) }];
    if (at.getHours() < 20) choices.push({ label: 'Tonight', at: new Date(at.getFullYear(), at.getMonth(), at.getDate(), 21, 0, 0, 0) });
    const morning = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1, 8, 0, 0, 0);
    choices.push({ label: 'Tomorrow morning', at: morning });
    return choices;
  }

  function localInput(date) {
    const two = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
  }

  // An action card shows the designed row in place of today's control, so from Later it needs its own way back.
  function mountBringBack(actions, item) {
    if (!offered(item)) return;
    setDisabled(button(actions, 'Bring back now', () => { void snooze(item, null); }), stateFor(item.id).sending);
  }

  // The designed row of an action card: it replaces the Later control and snoozes with nothing else sent.
  function mountRow(parent, item) {
    if (!offered(item)) return;
    const state = stateFor(item.id);
    const row = document.createElement('div');
    row.className = 'nq-later';
    row.dataset.testid = 'next-question-later-row';
    const label = document.createElement('span');
    label.className = 'nq-label';
    label.textContent = 'Or do it later';
    row.appendChild(label);
    mountChoices(row, item, state);
    mountAgain(row, state);
    parent.appendChild(row);
  }

  function mountChoices(parent, item, state) {
    const chips = document.createElement('div');
    chips.className = 'nq-chips';
    parent.appendChild(chips);
    const chip = (text, activate) => {
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'nq-chip';
      control.textContent = text;
      setDisabled(control, state.sending);
      control.addEventListener('click', activate);
      chips.appendChild(control);
    };
    for (const choice of laterChoices()) chip(choice.label, () => { void snooze(item, choice.at.toISOString()); });
    chip('Pick a time', () => { state.picking = !state.picking; redraw(); });
    if (!state.picking) return;
    const picker = document.createElement('div');
    picker.className = 'nq-later-picker';
    const input = document.createElement('input');
    input.type = 'datetime-local';
    input.setAttribute('aria-label', 'Return time');
    input.min = localInput(new Date(now()));
    input.value = state.pick;
    const set = document.createElement('button');
    set.type = 'button';
    set.className = 'nq-chip nq-set';
    set.textContent = 'Set';
    const ready = () => {
      const picked = Date.parse(input.value);
      return Number.isFinite(picked) && picked > now();
    };
    setDisabled(set, !ready());
    input.addEventListener('input', () => {
      state.pick = input.value;
      setDisabled(set, !ready());
    });
    set.addEventListener('click', () => {
      if (!ready()) return;
      state.picking = false;
      void snooze(item, new Date(input.value).toISOString());
    });
    picker.append(input, set);
    parent.appendChild(picker);
  }

  return { mount, mountRow, mountBringBack, snooze };
}

module.exports = { createQuestionLater };
