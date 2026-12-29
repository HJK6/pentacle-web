'use strict';

// The same card can return to an ordinary chat. Move its real actions so their
// controllers keep owning availability, pending state and confirmation.
function mountThreadOptions(head, rename, remove, full) {
  const doc = head.ownerDocument;
  const trigger = doc.createElement('button'), menu = doc.createElement('div');
  trigger.type = 'button';
  trigger.className = 'icon-button thread-options';
  trigger.title = 'Thread options';
  trigger.setAttribute('aria-label', trigger.title);
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.innerHTML = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 5h.01M12 12h.01M12 19h.01"/></svg>';
  menu.className = 'thread-options-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', trigger.title);
  trigger.hidden = menu.hidden = true;
  full.before(trigger, menu);

  function setThread(active) {
    close();
    head.classList.toggle('thread-heading', active);
    if (active === (rename.parentNode === menu)) return;
    for (const item of [rename, remove]) {
      if (active) {
        item.setAttribute('role', 'menuitem');
        item.tabIndex = -1;
        const label = doc.createElement('span');
        label.textContent = item.getAttribute('aria-label');
        item.append(label);
        menu.append(item);
      } else {
        item.removeAttribute('role');
        item.removeAttribute('tabindex');
        item.lastElementChild.remove();
        trigger.before(item);
      }
    }
  }

  const items = () => [...menu.children].filter(item => !item.hidden && !item.disabled);
  function outside(event) {
    if (!menu.contains(event.target) && !trigger.contains(event.target)) close(event.type === 'pointerdown');
  }
  function close(restore = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('pointerdown', outside, true);
    doc.removeEventListener('focusin', outside, true);
    if (restore && !trigger.hidden) trigger.focus();
  }
  function update() {
    trigger.hidden = rename.parentNode !== menu || head.classList.contains('head-asking') ||
      ![...menu.children].some(item => !item.hidden);
    if (trigger.hidden) close();
    else if (!menu.hidden && !items().includes(doc.activeElement)) close(true);
  }
  function open(last = false) {
    if (trigger.hidden) return;
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside, true);
    (items().at(last ? -1 : 0) || trigger).focus();
  }
  trigger.onclick = () => menu.hidden ? open() : close(true);
  // A press in the padding belongs to the menu, even outside its buttons.
  menu.addEventListener('pointerdown', event => {
    if (event.target === menu) event.stopPropagation();
  });
  // Dismiss before the chosen action moves focus to a dialog, input or question.
  menu.addEventListener('click', event => {
    const item = event.target.closest('button');
    if (menu.hidden || !item || item.disabled || item.hidden) event.stopPropagation();
    else close();
  }, true);
  function key(event) {
    if (menu.hidden && !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    if (event.key === 'Tab') { close(true); return; }
    if (!['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return close(true);
    if (menu.hidden) return open(event.key === 'ArrowUp');
    const choices = items(), index = choices.indexOf(doc.activeElement);
    if (!choices.length) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
      : (index + (event.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length;
    choices[next].focus();
  }
  trigger.onkeydown = menu.onkeydown = key;
  return { trigger, setThread, update, close };
}
// Give the model its own space. Only the lane may be ellipsized.
function showThreadSubtitle(node, model, lane) {
  const text = [model, lane].filter(Boolean).join(' · ');
  node.hidden = !text;
  node.title = text;
  node.replaceChildren();
  if (model) {
    const name = node.ownerDocument.createElement('span');
    name.className = 'thread-model';
    name.textContent = model;
    node.append(name);
  }
  if (lane) {
    const label = node.ownerDocument.createElement('span');
    label.textContent = (model ? ' · ' : '') + lane;
    node.append(label);
  }
}
module.exports = { mountThreadOptions, showThreadSubtitle };
