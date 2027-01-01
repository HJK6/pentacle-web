'use strict';
const { questionPlaces } = require('../../renderer/next/question_places');

/** An inventory as the page holds it when the service names where questions are: `{ spec_id: [lane_id, goal_id, goal_title, title] }`. */
exports.placed = (inventory, places) => ({ ...inventory, question_places: questionPlaces({ work_lanes: {
  question_places: Object.fromEntries(Object.entries(places).map(([specId, [lane_id, goal_id = null, goal_title = null, title = 'Item']]) => [specId, { lane_id, goal_id, goal_title, title }])),
} }) });
