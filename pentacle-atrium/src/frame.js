'use strict';

const roles = new Set(['desk', 'advisor', 'lane_lead', 'thread_lead', 'reader', 'planner', 'helper', 'worker']);
const states = new Set(['working', 'idle', 'stopped', 'limited', 'waiting']);

function unique(rows) {
  return Array.isArray(rows) && rows.every(row => typeof row?.id === 'string' && row.id) &&
    new Set(rows.map(row => row.id)).size === rows.length;
}

// A missing or invalid snapshot is never evidence that the team left.
function project(frame) {
  if (frame?.v !== 1 || frame.connected !== true || !unique(frame.lanes) || !unique(frame.agents)) return null;
  const rooms = new Map();
  for (const { id, title, icon, state } of frame.lanes) {
    if (typeof title !== 'string') return null;
    rooms.set(id, { id: 'lane:' + id, lane: id, title, icon, state, crew: [] });
  }
  const commons = { id: 'commons', title: 'Commons', crew: [] };
  for (const { id, lane, role, thread, state } of frame.agents) {
    const room = rooms.get(lane) || commons;
    room.crew.push({
      id, role: roles.has(role) ? role : 'unknown', state: states.has(state) ? state : 'unknown',
      thread: role === 'thread_lead' || thread === true, question: state === 'waiting',
    });
  }
  return [...rooms.values(), ...(commons.crew.length ? [commons] : [])];
}

module.exports = { project };
