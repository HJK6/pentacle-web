'use strict';

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * Where the service says each item with an open question is, from one lane list as received (chat-core keeps only the fields it
 * knows). Null for an older service, which does not say. A service that has just started may not know yet: then what it said
 * last stands, for the seconds until its next list. A page that was told nothing yet uses what it holds, as with an older service.
 */
function questionPlaces(frame, last = null) {
  const source = frame?.type === 'work_lanes.inventory' ? frame : frame?.work_lanes;
  if (!source || !Object.hasOwn(source, 'question_places')) return null;
  if (source.question_places === null) return last;
  const places = new Map();
  for (const [specId, place] of Object.entries(source.question_places)) {
    const laneId = text(place?.lane_id), goalId = text(place?.goal_id);
    if (laneId) places.set(specId, { laneId, title: text(place.title), goalId, goalTitle: goalId ? text(place.goal_title) : '' });
  }
  return places;
}

module.exports = { questionPlaces };
