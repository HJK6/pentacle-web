'use strict';

const { sliderPosition } = require('./reading_width');
const { MACHINE_ICONS, machineGlyph } = require('../machine_glyph');

function mountSettingsFields(host, { reading, microphone, machines }) {
  const doc = host.ownerDocument;
  const block = doc.createElement('section');
  block.className = 'next-width-setting';
  block.innerHTML = '<div class="next-setting-row"><label for="next-text-width">Text width</label>' +
    '<span class="next-width-value"><input id="next-text-width" type="text" inputmode="numeric" maxlength="4" autocomplete="off">' +
    '<span aria-hidden="true">px</span></span></div>' +
    '<input class="next-width-slider" type="range" min="480" max="1200" step="10" aria-label="Text width slider">';
  host.append(block);
  const field = block.querySelector('#next-text-width');
  const slider = block.querySelector('.next-width-slider');
  const sync = ({keepField = false} = {}) => {
    if (!keepField) field.value = String(reading.width);
    slider.value = String(sliderPosition(reading.width));
    slider.setAttribute('aria-valuetext', slider.value + ' pixels');
    slider.style.setProperty('--read-progress', ((Number(slider.value) - 480) / 720) * 100 + '%');
  };
  field.addEventListener('input', () => { if (reading.set(field.value)) sync({keepField: true}); });
  field.addEventListener('blur', () => sync());
  field.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); field.blur(); }
  });
  slider.addEventListener('input', () => { reading.set(slider.value); sync(); });
  block.addEventListener('focusin', e => { if (e.target === field || e.target === slider) reading.guide(true); });
  block.addEventListener('focusout', e => {
    if (e.relatedTarget !== field && e.relatedTarget !== slider) reading.guide(false);
  });
  sync();

  const mic = doc.createElement('section');
  mic.className = 'next-mic-setting';
  mic.innerHTML = '<div id="next-mic-heading">Microphone</div><button type="button" class="next-mic-choice" ' +
    'aria-expanded="false" aria-controls="next-mic-options"><span></span><i aria-hidden="true">⌄</i></button>' +
    '<div id="next-mic-options" class="next-mic-options" role="radiogroup" aria-labelledby="next-mic-heading" hidden></div>';
  host.append(mic);
  const current = mic.querySelector('button');
  const choices = mic.querySelector('.next-mic-options');
  let expanded = false, lastView = '';
  function paintMicrophone() {
    const { options, selection } = microphone.view;
    mic.hidden = options.length === 0;
    if (mic.hidden) expanded = false;
    const signature = JSON.stringify([options, selection, expanded]);
    if (lastView === signature) return;
    lastView = signature;
    const label = options.find(option => option.id === selection)?.label || 'System default';
    current.firstElementChild.textContent = label;
    current.setAttribute('aria-label', 'Microphone: ' + label);
    current.setAttribute('aria-expanded', String(expanded));
    choices.hidden = !expanded;
    choices.replaceChildren();
    if (!expanded) return;
    for (const option of options) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = option.label;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(option.id === selection));
      b.onclick = () => { expanded = false; microphone.choose(option.id); paintMicrophone(); current.focus(); };
      choices.append(b);
    }
  }
  current.onclick = () => { expanded = !expanded; paintMicrophone(); };
  paintMicrophone();

  // One row for each machine. Its icons open under it, and the service tells every client the choice.
  const hosts = doc.createElement('section');
  hosts.className = 'next-machine-setting';
  host.append(hosts);
  let openMachine = null, lastMachines = '';
  function paintMachines() {
    const rows = machines.view;
    hosts.hidden = rows.length === 0;
    const signature = JSON.stringify([rows, openMachine]);
    if (signature === lastMachines) return;
    lastMachines = signature;
    const focused = hosts.contains(doc.activeElement) ? doc.activeElement.dataset : null;
    hosts.innerHTML = '<div class="next-machine-heading">Machines</div>';
    for (const { id, label, color, icon } of rows) {
      const row = doc.createElement('button');
      row.type = 'button';
      row.className = 'next-machine-choice';
      row.dataset.machine = id;
      row.style.setProperty('--host', color);
      row.setAttribute('aria-expanded', String(openMachine === id));
      row.append(machineGlyph(doc, icon, { size: 22 }), doc.createElement('span'));
      row.lastChild.textContent = label;
      row.onclick = () => { openMachine = openMachine === id ? null : id; paintMachines(); };
      hosts.append(row);
      if (openMachine !== id) continue;
      const grid = doc.createElement('div');
      grid.className = 'next-machine-icons';
      grid.style.setProperty('--host', color);
      grid.setAttribute('role', 'radiogroup');
      grid.setAttribute('aria-label', label);
      for (const item of MACHINE_ICONS) {
        const choice = doc.createElement('button');
        choice.type = 'button';
        choice.title = item.label;
        choice.dataset.machine = id;
        choice.dataset.icon = item.key;
        choice.setAttribute('role', 'radio');
        choice.setAttribute('aria-label', item.label);
        choice.setAttribute('aria-checked', String(item.key === icon));
        choice.append(machineGlyph(doc, item.key, { size: 26 }));
        choice.onclick = () => machines.choose(id, item.key);
        grid.append(choice);
      }
      hosts.append(grid);
    }
    if (focused) [...hosts.querySelectorAll('button')]
      .find(button => button.dataset.machine === focused.machine && button.dataset.icon === focused.icon)?.focus();
  }
  paintMachines();

  return { paintMicrophone, paintMachines, destroy() { reading.guide(false); block.remove(); mic.remove(); hosts.remove(); } };
}

module.exports = { mountSettingsFields };
