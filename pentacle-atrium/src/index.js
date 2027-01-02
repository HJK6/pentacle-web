'use strict';
require('./style.css');
const { project } = require('./frame');
const { stage } = require('./scene');
const { stable, still } = require('./layout');
const { doors } = require('./doors');
const images = { castle: require('./castle.webp'), ship: require('./ship.webp') };

function mount(container, options = {}) {
  const { theme: initialTheme = 'castle', onRoom } = typeof options === 'string' ? { theme: options } : options;
  const doc = container.ownerDocument, win = doc.defaultView;
  const motion = win.matchMedia('(prefers-reduced-motion: reduce)');
  const body = doc.createElement('div');
  const note = doc.createElement('div');
  const canvas = doc.createElement('canvas');
  body.className = 'atrium';
  note.className = 'atrium-note';
  note.setAttribute('role', 'status');
  canvas.setAttribute('role', 'img');
  const entry = onRoom && doors(doc, onRoom);
  body.append(canvas, ...(entry ? [entry.body] : []), note);
  container.replaceChildren(body);
  let theme;
  let view,
    disposed = false,
    frame,
    last = 0,
    due = 0,
    elapsed = 0,
    loading = 0;
  let rooms = [],
    signature,
    connected = false,
    interval = 60;
  function active() {
    return !disposed && !doc.hidden && connected && !motion.matches && rooms.some((r) => r.crew.length);
  }
  function draw() {
    const before = win.performance.now();
    view.draw(elapsed);
    const after = win.performance.now();
    // Leave time for the rest of the workspace on slow displays.
    due = Math.max(before + interval, after + 4 * (after - before));
  }
  function tick(now) {
    if (!active()) return;
    if (now >= due) {
      elapsed += last ? Math.min(now - last, 250) / 1000 : 0;
      last = now;
      draw();
    }
    frame = win.requestAnimationFrame(tick);
  }
  function render() {
    win.cancelAnimationFrame(frame);
    last = 0;
    if (!view || disposed) return;
    note.textContent = !connected ? 'Reconnecting…' : rooms.some((r) => r.crew.length) ? '' : 'No agents';
    view.update(rooms, active());
    entry?.update(view.places());
    draw();
    if (active()) frame = win.requestAnimationFrame(tick);
  }
  function update(snapshot, selected = theme) {
    if (disposed) return;
    if (selected !== theme) choose(selected);
    const current = project(snapshot);
    const next = current ? stable(rooms, current) : still(rooms);
    const key = JSON.stringify([!!current, next]);
    if (key === signature) return;
    signature = key;
    connected = !!current;
    rooms = next;
    // Keep a large, always-on display economical. Sleeping crews only breathe.
    const working = rooms.reduce((n, r) => n + r.crew.filter((p) => p.state === 'working').length, 0);
    interval = working > 120 ? 100 : working > 0 ? 55 : 220;
    render();
  }
  async function choose(name) {
    theme = name === 'ship' ? 'ship' : 'castle';
    const request = ++loading;
    const image = new win.Image();
    image.src = images[theme];
    try {
      await image.decode();
    } catch {
      if (!disposed && request === loading) {
        note.textContent = 'Scene unavailable';
        theme = null;
      }
      return;
    }
    if (disposed || request !== loading) return;
    view = stage(canvas, image, theme);
    render();
  }
  motion.addEventListener('change', render);
  doc.addEventListener('visibilitychange', render);
  choose(initialTheme);
  function destroy() {
    disposed = true;
    win.cancelAnimationFrame(frame);
    motion.removeEventListener('change', render);
    doc.removeEventListener('visibilitychange', render);
    body.remove();
  }
  return { update, disconnect: () => update(null), destroy };
}
module.exports = { mount };
