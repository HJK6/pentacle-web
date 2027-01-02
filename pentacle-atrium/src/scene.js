'use strict';

const { actors } = require('./actors');
const { plan, pack, grid, roomFont, adapt } = require('./layout');
const W = 1920,
  H = 1080;
function seed(text) {
  let h = 7;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}
// The two painted cutaways have matching rooms on different floor plans.
const sets = {
  castle: { xs: [83, 467, 837, 1211, 1592], ys: [140, 362, 598, 830] },
  ship: { xs: [115, 490, 846, 1204, 1582], ys: [140, 356, 592, 830] },
};
const subjects = {
  chip: 0,
  cube: 1,
  server: 2,
  building: 3,
  globe: 4,
  film: 5,
  columns: 6,
  key: 7,
  phone: 8,
  moon: 9,
  briefcase: 10,
  leaf: 11,
  map: 4,
  compass: 10,
  book: 6,
};
function roomLabel(ctx, name, count, width, signal) {
  const padding = signal ? 28 : 16;
  const limit = Math.max(1, width - padding - 4);
  const suffix = count ? '  ·  ' + count : '';
  const measure = (text) => ctx.measureText(text).width;
  let text = name + suffix;
  if (measure(text) > limit) {
    const chars = Array.from(name);
    let lo = 0,
      hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (measure(chars.slice(0, mid).join('') + '…' + suffix) <= limit) lo = mid;
      else hi = mid - 1;
    }
    text = lo ? chars.slice(0, lo).join('') + '…' + suffix : count ? String(count) : '…';
  }
  return { text, span: Math.max(1, Math.min(width - 4, measure(text) + padding)) };
}
function stage(canvas, backdrop, theme) {
  const castle = theme === 'castle',
    ctx = canvas.getContext('2d', { alpha: false });
  const drawActor = actors(ctx, castle);
  const plate = canvas.ownerDocument.createElement('canvas');
  canvas.width = plate.width = W;
  canvas.height = plate.height = H;
  const base = plate.getContext('2d', { alpha: false });
  const { xs, ys } = sets[theme];
  const x0 = Math.round((xs[0] * W) / 1672),
    y0 = Math.round((ys[0] * H) / 941);
  const width = Math.round((xs[4] * W) / 1672) - x0,
    height = Math.round((ys[3] * H) / 941) - y0;
  let cast = [],
    tree,
    ids,
    rooms,
    from,
    to,
    weights,
    start;
  function room({ id, title, icon, x, y, w, h, crew, state }) {
    const art = id === 'commons' ? 3 : Object.hasOwn(subjects, icon) ? subjects[icon] : seed(id) % 12;
    const col = art % 4,
      row = Math.floor(art / 4);
    const sx = xs[col] + 6,
      sy = ys[row] + 8,
      sw = xs[col + 1] - sx - 6,
      sh = ys[row + 1] - sy - 8;
    const warm = castle ? '#fdcc82' : '#80d6ff';
    const busy = crew.some((p) => p.state === 'working');
    const inset = Math.min(5, w / 10, h / 10);
    base.save();
    base.translate(x + x0, y + y0);
    base.beginPath();
    base.rect(0, 0, w, h);
    base.clip();
    base.fillStyle = '#0d1022';
    base.fillRect(0, 0, w, h);
    // Centre-crop the source room, preserving its proportions.
    const zoom = Math.max(w / sw, h / sh);
    const cw = w / zoom,
      ch = h / zoom;
    base.drawImage(backdrop, sx + (sw - cw) / 2, sy + (sh - ch) / 2, cw, ch, 0, 0, w, h);
    const shade = base.createLinearGradient(0, 0, 0, h);
    shade.addColorStop(0, '#06092188');
    shade.addColorStop(0.45, '#070b1a19');
    shade.addColorStop(1, '#02081c90');
    base.fillStyle = shade;
    base.fillRect(0, 0, w, h);
    if (!busy) {
      base.fillStyle = crew.length ? '#07113275' : '#070b22b0';
      base.fillRect(0, 0, w, h);
    }
    const font = roomFont(w, h),
      cap = font * 1.6;
    const space = Math.max(1, h - cap - 2 * inset);
    const { size, cols, rows } = grid(Math.max(1, w - 3 * inset), space / 0.85, crew.length);
    for (let r = 0; r < rows; r++) {
      const n = Math.min(cols, crew.length - r * cols);
      const foot = h - inset * 1.5 - (rows - r - 1) * size * 0.85;
      if (rows > 1) {
        base.fillStyle = castle ? '#242033c9' : '#142439da';
        base.fillRect(inset, foot - size * 0.2, w - 2 * inset, size * 0.22);
        base.fillStyle = castle ? '#a27a55' : '#74879f';
        base.fillRect(inset, foot + 1, w - 2 * inset, 2);
      }
      const step = Math.min((w - inset * 3) / n, size * 1.32);
      for (let c = 0; c < n; c++) {
        const person = crew[r * cols + c];
        cast.push({
          person,
          x: x0 + x + w / 2 + (c - (n - 1) / 2) * step,
          y: y0 + y + foot,
          size,
          art,
          phase: (seed(person.id) % 2000) / 100,
        });
      }
    }
    base.strokeStyle = castle ? '#47374c' : '#38475e';
    base.lineWidth = inset * 1.6;
    base.strokeRect(0, 0, w, h);
    base.strokeStyle = castle ? '#93735b' : '#7393ac';
    base.lineWidth = 1;
    base.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
    base.font = '600 ' + font + 'px system-ui';
    const signal = state === 'blocked' || crew.some((p) => p.question);
    const { text, span } = roomLabel(base, title || '', crew.length, w, signal);
    base.beginPath();
    base.roundRect((w - span) / 2, 1, span, cap, cap * 0.31);
    base.fillStyle = '#0b1025ef';
    base.fill();
    base.strokeStyle = busy ? warm : '#697799';
    base.stroke();
    base.fillStyle = busy ? '#fff7dd' : '#ccd6f5';
    base.textAlign = 'center';
    base.textBaseline = 'middle';
    base.fillText(text, w / 2 + (signal ? 6 : 0), cap * 0.52, Math.max(1, span - (signal ? 28 : 16)));
    if (signal) {
      base.fillStyle = '#ffce58';
      base.beginPath();
      base.arc((w - span) / 2 + 6, cap / 2, 3, 0, Math.PI * 2);
      base.fill();
    }
    base.restore();
  }
  function paint() {
    cast = [];
    base.drawImage(backdrop, 0, 0, W, H);
    if (!rooms.length) {
      base.fillStyle = '#020c2777';
      base.fillRect(x0, y0, width, height);
    }
    pack(rooms, width, height, tree, weights).forEach(room);
    canvas.setAttribute('aria-label', rooms.map((r) => r.title + ' ' + r.crew.length).join(', ') || 'No agents');
  }
  function update(next, motion = true) {
    const key = JSON.stringify(next.map((r) => r.id));
    rooms = next;
    to = rooms.map((r) => r.crew.length);
    const nextTree = key !== ids ? plan(rooms, width, height) : adapt(rooms, width, height, tree);
    if (key !== ids || nextTree !== tree) {
      tree = nextTree;
      ids = key;
      weights = to;
    }
    from = motion ? weights : to;
    start = null;
    if (from.every((v, i) => v === to[i])) from = null;
    if (!from) weights = to;
    paint();
  }
  function draw(t) {
    if (from) {
      if (start === null) start = t;
      const p = Math.min(1, Math.max(0, (t - start) / 0.88));
      weights = to.map((v, i) => from[i] + (v - from[i]) * p * p * (3 - 2 * p));
      if (p >= 1) from = null;
      paint();
    }
    ctx.drawImage(plate, 0, 0);
    for (const a of cast) drawActor(a.person, a.x, a.y, a.size, t + a.phase, a.art);
  }
  // Where each room settles once the walls stop moving, in canvas pixels.
  function places() {
    return pack(rooms, width, height, tree, to).map((r) => ({ ...r, x: r.x + x0, y: r.y + y0 }));
  }
  return { update, draw, places };
}
module.exports = { stage, roomLabel, W, H };
