'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const layout = require('../renderer/next/layout');
const { mountStageLayout } = require('../renderer/next/stage_layout');
const { mountThreadOptions } = require('../renderer/next/thread_options');

test('Thread options padding and actions stay still while the heading can move the card', t => {
  const { window } = new JSDOM(`<main><aside></aside><section data-pane="chat">
    <header data-grab><button aria-label="Rename"></button><button aria-label="Delete"></button><button></button></header>
  </section></main>`);
  t.after(() => window.close());
  const stage = window.document.querySelector('main'), card = stage.querySelector('section');
  const head = card.querySelector('header');
  const options = mountThreadOptions(head, ...head.querySelectorAll('button'));
  options.setThread(true);
  options.update();
  options.trigger.click();
  const menu = head.querySelector('[role="menu"]');
  assert.equal(menu.hidden, false);
  const width = window.innerWidth = 1440;
  const state = layout.show(layout.shut(layout.createLayoutState(width), 'lanes', width), 'chat', 'one', width);
  stage.setPointerCapture = () => {};
  mountStageLayout({ stage, panes: () => ({ chat: card, assistant: stage.querySelector('aside') }),
    getState: () => state, onLayout: () => {}, onLift: () => {} });

  function drag(target) {
    const fire = (el, type, clientX) => el.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }),
      { pointerId: 1, pointerType: 'mouse', button: 0, clientX, clientY: 150 }));
    fire(target, 'pointerdown', 800);
    fire(stage, 'pointermove', 840);
    return card.classList.contains('fluid-lifted');
  }

  assert.equal(drag(menu), false, 'the padded edge belongs to the menu');
  assert.equal(drag(menu.querySelector('[role="menuitem"]')), false, 'a menu action cannot lift the card');
  menu.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(menu.hidden, true);
  assert.equal(window.document.activeElement, options.trigger);
  assert.equal(drag(head), true, 'the rest of the heading is still a drag handle');
});
