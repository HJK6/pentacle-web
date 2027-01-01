'use strict';

// Turn the session list into the display's version 1 frame (pentacle-atrium/FORMAT.md).
// Only the current authorized roster creates people. A work item, question or
// thread can describe an existing person but must never create a second one.
const priorities = ['desk', 'advisor', 'lane_lead', 'thread_lead', 'reader', 'planner', 'helper', 'worker'];
const kinds = {
  assistant: 'desk',
  advisor: 'advisor',
  nexus: 'planner',
  planner: 'planner',
  reviewer: 'reader',
  builder: 'worker',
  qa: 'reader',
  reader: 'reader',
  lead: 'lane_lead',
  dev: 'worker',
  worker: 'worker',
  helper: 'helper',
};
function frame({ sessions = [], lanes = [], connected = true }) {
  if (!connected) return { v: 1, connected: false };
  const rooms = new Map(),
    links = new Map(),
    heads = new Map(),
    people = new Map();
  for (const lane of lanes) {
    if (!lane?.lane_id || ['done', 'closed', 'finished'].includes(lane.state)) continue;
    const id = lane.lane_id;
    rooms.set(id, { id, title: lane.title || '', icon: lane.icon, state: lane.state });
    if (lane.lead?.qualifies && lane.lead.stream_id)
      heads.set(lane.lead.stream_id, { id, generation: lane.lead.generation });
    for (const item of lane.members || []) {
      if (item.terminal) continue;
      for (const seat of item.seats || []) {
        const key = seat.stream_id;
        links.set(key, links.has(key) && links.get(key) !== id ? null : id);
      }
    }
  }
  for (const s of sessions) {
    if (!s?.stream_id || s.closed_at || s.status === 'closed') continue;
    // The assistant proxy represents the workspace. Only its bound agent is a person.
    if (s.role === 'assistant_composite' || s.session_kind === 'assistant_composite') continue;
    people.set(s.stream_id, s);
  }
  function home(s, seen = new Set()) {
    if (!s || seen.has(s.stream_id)) return null;
    seen.add(s.stream_id);
    if (s.atrium) return rooms.has(s.atrium.lane_id) ? s.atrium.lane_id : null;
    const lead = heads.get(s.stream_id);
    if (lead && (!lead.generation || !s.session_generation || lead.generation === s.session_generation)) return lead.id;
    if (links.has(s.stream_id)) return links.get(s.stream_id);
    return home(people.get(s.parent_stream_id), seen);
  }
  const agents = [];
  for (const s of people.values()) {
    const lane = home(s),
      a = s.atrium;
    const roles = Array.isArray(a?.roles) ? a.roles : [];
    const role =
      priorities.find((r) => roles.includes(r)) ||
      (lane && heads.get(s.stream_id)?.id === lane
        ? 'lane_lead'
        : Object.hasOwn(kinds, s.role)
          ? kinds[s.role]
          : 'unknown');
    const stale =
      s.online === false ||
      s.host_status === 'offline' ||
      s.capture_liveness === 'transport_unknown' ||
      s.pane_status === 'pane_unresponsive';
    agents.push({
      id: JSON.stringify([s.stream_id, s.session_generation]),
      lane: rooms.has(lane) ? lane : null,
      role,
      thread: roles.includes('thread_lead'),
      state: a?.hold || (stale ? 'unknown' : s.question ? 'waiting' : s.working ? 'working' : 'idle'),
    });
  }
  return { v: 1, connected: true, lanes: [...rooms.values()], agents };
}
module.exports = { frame };
