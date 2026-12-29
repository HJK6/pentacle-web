'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountThreads } = require('../renderer/next/threads');
const { installSharedChatView } = require('./fixtures/shared_chat_view.cjs');

function open(t) {
  const { window } = new JSDOM('<section class="card"></section>');
  installSharedChatView(window);
  const doc = window.document, card = doc.querySelector('section');
  const actions = [], thread = { id: 'one', title: 'One', history: [], waiting: true, canLink: true,
    manage: { subject: 'thread', canDelete: true, name: 'One', question: 'Delete thread?',
      rename: name => actions.push(name), remove: () => actions.push('removed') },
    replace: { id: 'one', canStart: true } };
  const view = mountThreads(card, { icons: { rename: '<svg></svg>', trash: '<svg></svg>', status: '<svg data-checklist></svg>' },
    replaceView: { choices: async () => { throw new Error('Offline'); } }, onLink: () => actions.push('linked') });
  t.after(() => { view.destroy(); window.close(); });
  view.update([thread]);
  const button = name => card.querySelector('[aria-label="' + name + '"]');
  card.querySelector('[aria-label^="Open One"]').click();
  const trigger = button('Thread options');
  const key = value => doc.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  return { card, doc, view, thread, actions, button, trigger, key };
}

test('one fixed checklist and no linked creation shortcut or inline management actions', t => {
  const { button, card } = open(t);
  assert.equal(button('Switch thread').title, 'One');
  const status = button('Status');
  assert.ok(status.querySelector('[data-checklist]'));
  assert.equal(status.textContent, '');
  assert.equal(button('New linked thread'), null);
  assert.equal(card.querySelector('.card-head > [aria-label="Rename"]'), null);
  assert.equal(card.querySelector('.card-head > [aria-label="Delete"]'), null);
  assert.equal(button('Swap model'), null);
  status.click();
  assert.equal(status.getAttribute('aria-expanded'), 'true');
  assert.equal(status.textContent, '');
  assert.ok(status.querySelector('[data-checklist]'));
});

test('menu uses current actions, dismisses on outside press and restores focus after escape and cancel', t => {
  const { button, card, doc, trigger, actions, key } = open(t);
  assert.ok(trigger);
  trigger.click();
  const menu = card.querySelector('[role="menu"]');
  assert.deepEqual([...menu.querySelectorAll('[role="menuitem"]')].map(el => el.textContent), ['Change agent', 'Rename', 'Delete']);
  assert.equal(doc.activeElement, button('Change agent'));
  key('ArrowDown');
  assert.equal(doc.activeElement, button('Rename'));
  assert.equal(key('Escape'), false);
  assert.equal(doc.activeElement, trigger);
  assert.equal(menu.hidden, true);
  trigger.click();
  card.querySelector('.threads-history').dispatchEvent(new doc.defaultView.MouseEvent('pointerdown', { bubbles: true }));
  assert.equal(menu.hidden, true);
  trigger.click(); button('Delete').click();
  assert.equal(menu.hidden, true);
  card.querySelector('.next-chat-cancel').click();
  assert.equal(doc.activeElement, trigger);
  assert.deepEqual(actions, []);
});

test('losing permissions removes open options and a detached action cannot affect another thread', t => {
  const { button, view, trigger, thread, actions, card } = open(t);
  trigger.click();
  const old = button('Rename');
  view.update([{ ...thread, manage: null, replace: null }]);
  assert.equal(trigger.hidden, true);
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  old.click();
  assert.equal(card.querySelector('.next-chat-edit'), null);
  assert.deepEqual(actions, []);
});

test('a refresh keeps an open menu usable and skips a disabled change', t => {
  const { doc, button, key, view, trigger, thread } = open(t);
  view.update([{ ...thread, replace: { ...thread.replace, canStart: false } }]);
  trigger.focus();
  key('ArrowDown');
  assert.equal(button('Change agent').disabled, true);
  assert.equal(doc.activeElement, button('Rename'));
  view.update([{ ...thread, replace: { ...thread.replace, canStart: false } }]);
  key('ArrowUp');
  assert.equal(doc.activeElement, button('Delete'));
  key('Home');
  assert.equal(doc.activeElement, button('Rename'));
  key('Tab');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
});

test('the picker closes when the same thread acquires a new agent generation', t => {
  const { doc, button, view, trigger, thread } = open(t);
  doc.defaultView.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const update = generation => view.update([{ ...thread, replace: { ...thread.replace, lead: { stream_id: 'one', generation } } }]);
  update('first');
  trigger.click();
  button('Change agent').click();
  assert.ok(doc.querySelector('dialog'));
  update('first');
  assert.ok(doc.querySelector('dialog'));
  update('second');
  assert.equal(doc.querySelector('dialog'), null);
});
