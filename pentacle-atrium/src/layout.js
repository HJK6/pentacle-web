'use strict';

function order(previous, next) {
  const rank = new Map(previous.map((v, i) => [v.id, i]));
  return next.slice().sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
}
function stable(previous, next) {
  const old = new Map(previous.map((r) => [r.id, r.crew]));
  return order(previous, next).map((r) => ({ ...r, crew: order(old.get(r.id) || [], r.crew) }));
}
// Without a source nobody is known to be at work. Rooms and places stay.
function still(rooms) {
  return rooms.map((r) => ({ ...r, crew: r.crew.map((p) => ({ ...p, state: 'unknown', question: false })) }));
}
// A change in headcount moves walls within the existing floor plan. New or
// removed lanes get a fresh plan. Activity, titles and roles do not affect it.
function plan(rooms, width, height) {
  const area = (room) => 2.6 + room.crew.length;
  function divide(start, end, w, h) {
    if (end - start === 1) return start;
    const vertical = w / h > 1.43;
    const total = rooms.slice(start, end).reduce((v, r) => v + area(r), 0);
    let cut = start + 1,
      weight = area(rooms[start]);
    while (cut < end - 1 && weight + area(rooms[cut]) / 2 < total / 2) weight += area(rooms[cut++]);
    const ratio = weight / total;
    return {
      vertical,
      first: divide(start, cut, vertical ? w * ratio : w, vertical ? h : h * ratio),
      last: divide(cut, end, vertical ? w * (1 - ratio) : w, vertical ? h : h * (1 - ratio)),
    };
  }
  return rooms.length ? divide(0, rooms.length, width, height) : null;
}
function pack(rooms, width, height, tree = plan(rooms, width, height), weights = rooms.map((r) => r.crew.length)) {
  const fitted = [];
  function weigh(node) {
    if (typeof node === 'number') return { index: node, mass: 2.6 + weights[node] };
    const a = weigh(node.first),
      b = weigh(node.last);
    return { vertical: node.vertical, a, b, mass: a.mass + b.mass };
  }
  function split(node, x, y, w, h) {
    if (node.index !== undefined) {
      fitted.push({ ...rooms[node.index], x, y, w, h });
      return;
    }
    const { vertical, a, b, mass } = node;
    const mid = Math.round(((vertical ? w : h) * a.mass) / mass);
    if (vertical) {
      split(a, x, y, mid, h);
      split(b, x + mid, y, w - mid, h);
    } else {
      split(a, x, y, w, mid);
      split(b, x, y + mid, w, h - mid);
    }
  }
  if (tree !== null) split(weigh(tree), 0, 0, width, height);
  return fitted;
}
function grid(w, h, count) {
  let best = { size: 0, rows: 0, cols: 0 };
  for (let rows = 1; rows <= count; rows++) {
    const cols = Math.ceil(count / rows);
    const size = Math.min(w / cols, h / rows, 110);
    if (size > best.size) best = { rows, cols, size };
  }
  return best;
}
const roomFont = (w, h) => Math.max(5, Math.min(17, h * 0.155, w * 0.115));

// The roster can arrive before its placements. Keep familiar walls unless
// the target sizes would make an occupied room too small to read.
function adapt(rooms, width, height, tree) {
  const score = (candidate) =>
    pack(rooms, width, height, candidate).reduce(
      (min, r) => (r.crew.length ? Math.min(min, roomFont(r.w, r.h)) : min),
      17,
    );
  const old = score(tree);
  if (old >= 10) return tree;
  const fresh = plan(rooms, width, height);
  return score(fresh) > old ? fresh : tree;
}
module.exports = { stable, still, plan, pack, grid, roomFont, adapt };
