'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { project } = require('../src/frame');
const { pack, grid, plan } = require('../src/layout');
const persons = rooms => rooms.flatMap(room => room.crew);
test('unplaced agents, invalid updates and empty snapshots are distinct', () => {
  const agent = {id:'x', lane:'commons', role:'advisor', state:'idle'};
  const snapshot = {v:1, connected:true, lanes:[], agents:[agent]};
  assert.equal(project(snapshot)[0].title, 'Commons');
  snapshot.lanes.push({id:'commons', title:'Study'});
  assert.equal(project(snapshot)[0].crew[0].role, 'advisor');
  assert.equal(project({...snapshot, connected:false}), null);
  assert.equal(project({...snapshot, agents:[agent,agent]}), null);
  assert.deepEqual(project({...snapshot, lanes:[], agents:[]}), []);
});
test('all agents have a grid position inside a unique room, even under skewed loads', () => {
  assert.deepEqual(pack([], 1600, 800), []);
  for (const count of [0, 5, 60, 96, 250])
    for (const skew of [true, false]) {
      const lanes = Array.from({ length: 20 }, (_, i) => ({id:'r'+i,title:'Room'}));
      const sessions = Array.from({ length: count }, (_, i) => ({id:'s'+i,lane:'r'+(skew ? 0 : i%20)}));
      const rooms = project({ v:1, connected:true, lanes, agents:sessions });
      const layout = pack(rooms, 1660, 790);
      assert.equal(new Set(persons(layout).map((p) => p.id)).size, count);
      assert.equal(
        layout.reduce((n, r) => n + r.w * r.h, 0),
        1660 * 790,
      );
      for (const r of layout) {
        assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1660 && r.y + r.h <= 790);
        for (const o of layout)
          if (r !== o) assert.ok(r.x >= o.x + o.w || r.y >= o.y + o.h || o.x >= r.x + r.w || o.y >= r.y + r.h);
        const { size, cols, rows } = grid(r.w - 15, (r.h - 38) / 0.85, r.crew.length);
        assert.ok(rows * cols >= r.crew.length);
        if (r.crew.length) assert.ok(size > 20);
      }
    }
});
test('extra agents expand the original room and returning to the original crew restores its bounds', () => {
  const rooms = Array.from({ length: 20 }, (_, i) => ({ id: String(i), crew: Array(i ? 2 : 14) }));
  const tree = plan(rooms, 1660, 790);
  const area = () => {
    const { w, h } = pack(rooms, 1660, 790, tree)[0];
    return w * h;
  };
  const first = area();
  rooms[0].crew = Array(43);
  assert.ok(area() > first);
  rooms[0].crew = Array(14);
  assert.equal(area(), first);
});

test('an initial roster in Commons can move into readable rooms without reopening the card', () => {
  const { adapt, roomFont } = require('../src/layout');
  const counts = [43, 22, 14, 9, 7, 5, 4, 3, 2, 2, 1, 1, 1, 1, 0, 0, 0, 0, 2];
  const rooms = counts.map((n, i) => ({ id: String(i), crew: Array(n).fill({}) }));
  const width = 1733,
    height = 792;
  const before = plan(
    rooms.map((r, i) => ({ ...r, crew: Array(i === 18 ? 117 : 0) })),
    width,
    height,
  );
  const planned = adapt(rooms, width, height, before);
  const fitted = pack(rooms, width, height, planned);
  assert.ok(fitted.filter((r) => r.crew.length).every((r) => roomFont(r.w, r.h) >= 10));
  assert.equal(adapt(rooms, width, height, planned), planned);
  assert.equal(persons(fitted).length, 117);
});

test('a tight label keeps the count and leaves a gap for the signal', () => {
  const { roomLabel } = require('../src/scene');
  const context = { measureText: (text) => ({ width: Array.from(text).length * 7 }) };
  const label = roomLabel(context, 'Long room with a signal', 43, 120, true);
  assert.match(label.text, /….*43$/);
  assert.ok(context.measureText(label.text).width + 26 <= label.span);
  assert.ok(label.span <= 116);
});

test('without a source the rooms stay and nobody is shown at work', () => {
  const { stable, still } = require('../src/layout');
  const snapshot = { v: 1, connected: true, lanes: [{ id: '1', title: 'Workshop', state: 'active' }],
    agents: [{ id: 'a', lane: '1', role: 'worker', state: 'working' }, { id: 'b', lane: '1', role: 'reader', state: 'waiting' }] };
  const before = stable([], project(snapshot)), lost = still(before);
  assert.deepEqual(lost.map((r) => [r.id, r.crew.map((p) => [p.id, p.role, p.state, p.question])]),
    [['lane:1', [['a', 'worker', 'unknown', false], ['b', 'reader', 'unknown', false]]]]);
  assert.deepEqual(stable(lost, project(snapshot)), before);
});

// Every drawing call is accepted. Only text needs a width.
function fakeCanvas() {
  const context = new Proxy({}, {
    get: (_, name) => name === 'measureText' ? text => ({ width: text.length * 7 }) :
      () => ({ addColorStop() {} }),
    set: () => true,
  });
  const canvas = { getContext: () => context, setAttribute() {} };
  canvas.ownerDocument = { createElement: fakeCanvas };
  return canvas;
}
test('places give every room its settled bounds while the walls still move', () => {
  const { stage, W, H } = require('../src/scene');
  const crowd = busy => project({ v:1, connected:true,
    lanes: ['a', 'b', 'c'].map(id => ({ id, title: id })),
    agents: Array.from({ length: 24 }, (_, i) => ({ id: String(i), lane: i < busy ? 'a' : 'b' })) });
  for (const theme of ['castle', 'ship']) {
    const view = stage(fakeCanvas(), {}, theme);
    view.update(crowd(2));
    const before = view.places();
    assert.deepEqual(before.map(r => r.lane), ['a', 'b', 'c']);
    for (const r of before) assert.ok(r.x > 0 && r.y > 0 && r.x + r.w < W && r.y + r.h < H);
    view.update(crowd(20));
    const [room] = view.places();
    assert.ok(room.w * room.h > before[0].w * before[0].h);
    view.draw(0);
    view.draw(5);
    assert.deepEqual(view.places()[0], room);
  }
});

test('a thread lead with another role and a chosen room survive the frame', () => {
  const [room] = project({ v:1, connected:true, lanes:[{ id:'1', title:'Vault', icon:'key' }], agents:[
    { id:'a', lane:'1', role:'lane_lead', thread:true }, { id:'b', lane:'1', role:'thread_lead' }, { id:'c', lane:'1', role:'worker' }] });
  assert.equal(room.icon, 'key');
  assert.deepEqual(room.crew.map(p => [p.role, p.thread]), [['lane_lead', true], ['thread_lead', true], ['worker', false]]);
});
