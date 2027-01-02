'use strict';

const { W, H } = require('./scene');

// One transparent button per lane over the painted rooms, so pointer, touch,
// keyboard and screen reader all work. Commons is not a lane and has none.
function doors(doc, open) {
  const body = doc.createElement('div');
  const known = new Map();
  body.className = 'atrium-doors';
  function update(rooms) {
    const lanes = rooms.filter((r) => r.lane !== undefined);
    const current = new Set(lanes.map((r) => r.id));
    for (const [id, door] of known) {
      if (current.has(id)) continue;
      door.remove();
      known.delete(id);
    }
    for (const { id, lane, title, crew, x, y, w, h } of lanes) {
      let door = known.get(id);
      if (!door) {
        door = doc.createElement('button');
        door.type = 'button';
        door.addEventListener('click', () => open(lane));
        known.set(id, door);
        body.append(door);
      }
      door.setAttribute('aria-label', `${title}, ${crew.length} ${crew.length === 1 ? 'agent' : 'agents'}`);
      Object.assign(door.style, {
        left: (x / W) * 100 + '%',
        top: (y / H) * 100 + '%',
        width: (w / W) * 100 + '%',
        height: (h / H) * 100 + '%',
      });
    }
  }
  return { body, update };
}
module.exports = { doors };
