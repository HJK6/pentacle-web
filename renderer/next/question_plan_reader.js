'use strict';

const { parseMarkdown } = require('../../pentacle-chat-core/src/services/markdown.ts');

function add(parent, tag, className, text) {
  const node = parent.ownerDocument.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  parent.append(node);
  return node;
}

// Use the shared Markdown grammar without transcript localization, active links,
// report annotations or external loads. Text is never interpreted as HTML.
function inline(parent, tokens) {
  for (const token of tokens) {
    switch (token.type) {
      case 'text': parent.append(token.value); break;
      case 'break': add(parent, 'br'); break;
      case 'code': add(parent, 'code', '', token.value); break;
      case 'strong':
      case 'em': inline(add(parent, token.type), token.children); break;
      case 'link':
        inline(parent, token.children);
        parent.append(' (' + token.href + ')');
        break;
    }
  }
}

function table(parent, block) {
  const viewport = add(parent, 'div', 'question-plan-table');
  const table = add(viewport, 'table');
  function row(group, tag, cells) {
    const tr = add(group, 'tr');
    cells.forEach((tokens, i) => {
      const cell = add(tr, tag);
      if (tag === 'th') cell.scope = 'col';
      if (block.align[i]) cell.style.textAlign = block.align[i];
      inline(cell, tokens);
    });
  }
  row(add(table, 'thead'), 'th', block.header);
  const body = add(table, 'tbody');
  for (const cells of block.rows) row(body, 'td', cells);
}

function renderPlan(body, markdown) {
  for (const block of parseMarkdown(markdown)) {
    switch (block.type) {
      case 'heading': inline(add(body, 'h' + block.level), block.children); break;
      case 'paragraph': inline(add(body, 'p'), block.children); break;
      case 'hr': add(body, 'hr'); break;
      case 'code_block': add(add(body, 'pre'), 'code', '', block.text); break;
      case 'table': table(body, block); break;
      case 'list': {
        const list = add(body, block.ordered ? 'ol' : 'ul');
        for (const item of block.items) inline(add(list, 'li'), item);
        break;
      }
    }
  }
}

// The opener owns authorization, the current revision and the return route.
// Borrow its one live card, including the draft, until close or withdrawal.
// `top` is where he last read. The returned close gives that place back, before any jump to the choices.
function mountPlanReader({ document, frame, title, plan, top = 0, mountCard, onAnswer, onClose }) {
  if (frame.querySelector('.question-plan-reader')) throw new Error('Plan already open');
  const root = document.createElement('section');
  root.className = 'question-plan-reader';
  root.setAttribute('aria-label', title);
  const bar = add(root, 'div', 'question-plan-bar');
  function action(name, label) {
    const button = add(bar, 'button', '', label);
    button.type = 'button';
    button.dataset.planAction = name;
    return button;
  }
  const back = action('back', 'Back');
  add(bar, 'strong', '', title).title = title;
  const answer = action('answer', 'Answer');
  const scroll = add(root, 'div', 'question-plan-reader-scroll');
  scroll.tabIndex = 0;
  const body = add(scroll, 'article', 'rv-body');
  renderPlan(body, plan.markdown);
  const slot = add(scroll, 'div', 'question-plan-card');

  const opener = document.activeElement;
  const staticFrame = document.defaultView.getComputedStyle(frame).position === 'static';
  if (staticFrame) frame.classList.add('question-plan-frame');
  frame.append(root);
  let restore;
  try {
    restore = mountCard(slot);
  } catch (error) {
    root.remove();
    if (staticFrame) frame.classList.remove('question-plan-frame');
    throw error;
  }
  const siblings = [...frame.children].filter(node => node !== root && !node.hasAttribute('inert'));
  for (const sibling of siblings) sibling.setAttribute('inert', '');
  scroll.focus({ preventScroll: true });
  scroll.scrollTop = top;
  let jump = null;
  back.onclick = () => onClose();
  answer.onclick = () => {
    // Keep the origin and any outer scroll container exactly where they were.
    const from = jump && jump.to === scroll.scrollTop ? jump.from : scroll.scrollTop;
    scroll.scrollTop += slot.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    onAnswer();
    jump = { from, to: scroll.scrollTop };
  };
  let disposed = false;
  return () => {
    if (disposed) return undefined;
    disposed = true;
    const place = jump && jump.to === scroll.scrollTop ? jump.from : scroll.scrollTop;
    back.onclick = answer.onclick = null;
    const returnFocus = root.contains(document.activeElement);
    for (const sibling of siblings) sibling.removeAttribute('inert');
    try {
      restore();
    } finally {
      root.remove();
      if (staticFrame) frame.classList.remove('question-plan-frame');
      if (returnFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    }
    return place;
  };
}

module.exports = { mountPlanReader };
