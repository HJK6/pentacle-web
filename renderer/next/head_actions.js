'use strict';

// Rename and Delete in a card header, for a chat or a thread. Enter or blur saves, Escape cancels,
// and Delete asks in place before anything ends. `target` names what the card shows now, or null.
function mountHeadActions({ card, head, heading, title, renameButton, deleteButton, controls, target, onEdit = () => {}, onAsk = () => {} }) {
  const doc = card.ownerDocument;
  let editing = null, asking = null, notice = null;
  const make = (tag, cls, text) => {
    const el = doc.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    if (tag === 'button') el.type = 'button';
    return el;
  };
  const ready = () => { const item = target(); return item && !item.pending && !editing && !asking ? item : null; };

  function finishRename(edit, save, restoreFocus) {
    if (editing !== edit) return; // Escape may cause a subsequent blur.
    editing = null;
    const name = edit.input.value.trim();
    edit.input.remove();
    title.hidden = false;
    if (save && name && name !== edit.item.name) void edit.item.rename(name);
    else onEdit();
    // Enter and Escape return focus to the title; a blur leaves it where the reader put it.
    if (restoreFocus) title.focus();
  }
  function startRename() {
    const item = ready();
    if (!item) return;
    item.dismiss?.();
    const input = make('input', 'next-chat-edit');
    input.type = 'text';
    input.value = item.name;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', item.subject === 'thread' ? 'Thread name' : 'Chat name');
    const edit = editing = { item, input };
    input.addEventListener('blur', () => finishRename(edit, true, false));
    input.addEventListener('keydown', event => {
      if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      finishRename(edit, event.key === 'Enter', true);
    });
    title.hidden = true;
    onEdit();
    heading.prepend(input);
    input.focus(); input.select();
  }

  function endAsk(restore) {
    if (!asking) return;
    asking.remove();
    asking = null;
    head.classList.remove('head-asking');
    onAsk();
    if (restore) (deleteButton.closest('[role="menu"]') ? head.querySelector('.thread-options') : deleteButton).focus();
  }
  function startDelete() {
    const item = ready();
    if (!item || item.canDelete === false) return;
    item.dismiss?.();
    asking = make('span', 'next-chat-ask');
    const cancel = make('button', 'next-chat-cancel', 'Cancel');
    const confirm = make('button', 'next-chat-confirm', 'Delete');
    asking.append(make('span', 'next-chat-question', item.question), cancel, confirm);
    cancel.onclick = () => endAsk(true);
    confirm.onclick = () => { endAsk(false); void item.remove(); };
    for (const control of controls) control.hidden = true;
    head.classList.add('head-asking');
    head.append(asking);
    cancel.focus();
  }
  // A notice is one line, or { text, again } where Try again can help.
  function showNotice(item) {
    if (notice?.shown === item?.notice) return;
    notice?.el.remove();
    notice = null;
    if (!item?.notice) return;
    const shown = item.notice, { text, again } = typeof shown === 'string' ? { text: shown } : shown;
    const el = make('p', 'thread-notice', text), close = make('button', '', '×');
    el.setAttribute('role', 'alert');
    close.setAttribute('aria-label', 'Dismiss');
    close.onclick = () => target()?.dismiss?.();
    if (again) {
      const retry = make('button', 'thread-notice-again', 'Try again');
      retry.onclick = () => { const now = ready(); if (now) void again(now, startDelete); };
      el.append(retry);
    }
    el.append(close);
    card.append(el);
    notice = { shown, el };
  }
  // Paint what the target offers. A target that is gone offers nothing.
  function update() {
    const item = target();
    showNotice(item);
    if (asking) return;
    renameButton.hidden = !item;
    deleteButton.hidden = !item || item.canDelete === false;
    renameButton.disabled = !!item?.pending;
    deleteButton.disabled = !!item?.pending;
  }

  renameButton.onclick = startRename;
  deleteButton.onclick = startDelete;
  // Escape answers an open Delete question before the page uses it (for example to leave full screen).
  const onKey = event => {
    if (event.key !== 'Escape' || !asking) return;
    event.preventDefault();
    event.stopPropagation();
    endAsk(true);
  };
  card.addEventListener('keydown', onKey);
  return { update, endAsk, get editing() { return !!editing; }, get asking() { return !!asking; },
    /** The card shows something else now. Nothing typed here belongs to it. */
    reset() {
      if (editing) { const { input } = editing; editing = null; input.remove(); title.hidden = false; }
      endAsk(false);
      showNotice(null);
    },
    destroy() { card.removeEventListener('keydown', onKey); } };
}
module.exports = { mountHeadActions };
