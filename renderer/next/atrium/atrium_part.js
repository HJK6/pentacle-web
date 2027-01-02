'use strict';
require('./style.css');
const { mount } = require('../../../pentacle-atrium/src');
const { frame } = require('./roster');

const KEY = 'pentacle.atrium.theme';

function mountAtrium(card, { read, subscribe, storage, openLane }) {
  const win = card.ownerDocument.defaultView;
  const toggle = card.ownerDocument.createElement('button');
  let theme = 'castle', refresh = null;
  try {
    if (storage?.getItem(KEY) === 'ship') theme = 'ship';
  } catch {}
  toggle.className = 'atrium-switch';
  card.classList.add('atrium-card');
  card.querySelector('.hosted-head h1').after(toggle);
  const display = mount(card.querySelector('.hosted-body'), { theme, onRoom: openLane });
  function update() {
    toggle.textContent = theme === 'castle' ? 'Spaceship' : 'Castle';
    display.update(frame(read()), theme);
  }
  toggle.onclick = () => {
    theme = theme === 'castle' ? 'ship' : 'castle';
    try {
      storage?.setItem(KEY, theme);
    } catch {}
    update();
  };
  const remove = subscribe(() => {
    refresh ??= win.setTimeout(() => {
      refresh = null;
      update();
    }, 80);
  });
  update();
  return () => {
    remove();
    win.clearTimeout(refresh);
    display.destroy();
    toggle.remove();
    card.classList.remove('atrium-card');
  };
}
module.exports = { mountAtrium };
