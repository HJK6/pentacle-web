'use strict';

// After a service restart, and at every later refresh, the page reads again only the lane on screen. Where a question is, the
// service says in the lane list; the page asks no lane for it. The real read controller, questions and lanes card over a fake
// service; every name is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountLanesCard } = require('../renderer/next/lanes');
const { createLaneReads } = require('../renderer/next/lane_reads');
const { createQuestions } = require('../renderer/next/questions');
const { questionPlaces } = require('../renderer/next/question_places');

const LANES = ['quay', 'mill', 'barn', 'yard'];
const ITEMS = 12; // four more than the inventory previews
const settle = async () => { for (let i = 0; i < 40; i += 1) await new Promise(resolve => setImmediate(resolve)); };

/** `service`: 'names' where questions are, is 'older' and does not, or is 'starting' and does not know yet. */
function mount(t, { asked = [], service = 'names' } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://example.test/' });
  const { window } = dom, root = window.document.getElementById('root');
  let visibility = 'visible', revision = 'a', onScreen = true, held = null;
  Object.defineProperty(window.document, 'visibilityState', { configurable: true, get: () => visibility });
  const calls = [], moved = new Map();
  let asleep = [], seat = 'working', last = null;
  const specId = (lane, n) => `spec-${lane}-${String(n).padStart(2, '0')}`;
  const ids = lane => [...LANES.flatMap(from => Array.from({ length: ITEMS }, (_, n) => specId(from, n)).filter(id => (moved.get(id) || from) === lane))]
    .concat([...moved].filter(([id, to]) => to === lane && !/-\d\d$/.test(id)).map(([id]) => id)).sort();
  const members = lane => ids(lane).map((id, n) => ({ spec_id: id, lead_seat: { stream_id: 'fixture:lead', activity: seat }, goal_id: `goal-${lane}`, title: `${lane} item ${n} ${revision}`,
    status: 'in_progress', open_questions: { count: asked.filter((asking, at) => asking === id && !asleep.includes(at)).length, first_question_id: null } }));
  const goals = lane => [{ goal_id: `goal-${lane}`, title: `Goal ${lane}`, rank: 1, pos: 0, state: 'in_progress', total: ITEMS, done: 0, moving: ITEMS, blocked: 0, working: false }];
  // As the service: the first eight items, and one with an open question whenever the lane has any.
  const preview = lane => {
    const all = members(lane), first = all.slice(0, 8), hit = all.find(member => member.open_questions.count);
    return hit && !first.some(member => member.open_questions.count) ? [...first.slice(0, -1), hit] : first;
  };
  const named = () => Object.fromEntries(LANES.flatMap(lane => members(lane).filter(member => asked.includes(member.spec_id))
    .map(member => [member.spec_id, { lane_id: lane, goal_id: member.goal_id, goal_title: goals(lane)[0].title, title: member.title }])));
  // As the page takes a pushed list over (entry.js).
  const inventory = () => {
    last = questionPlaces({ work_lanes: service === 'older' ? {} : { question_places: service === 'starting' ? null : named() } }, last);
    return { ...listed(), question_places: last };
  };
  const listed = () => ({ truncated: false, counts: { open: LANES.length }, lanes: LANES.map(lane => ({ lane_id: lane, title: `Lane ${lane}`, icon: 'flask',
    detail_revision: revision.repeat(64), version: 1, goals: goals(lane), goals_total: 1, goal_road: 'm', goal_classes: 'm-',
    progress: { members: preview(lane), members_total: ids(lane).length } })) });
  const show = (lane, options) => {
    calls.push({ lane, ...options });
    const rest = members(lane).filter(member => !options.membersAfter || member.spec_id > options.membersAfter), page = rest.slice(0, options.membersLimit);
    const next = page.length < rest.length ? page.at(-1).spec_id : null;
    const reply = { type: 'work_lanes.show.ok', lane: { lane_id: lane, version: 1, members: page.map(member => member.spec_id) }, members: page, members_total: ids(lane).length, members_next: next,
      projection: { lane_id: lane, goals: goals(lane), goals_total: 1, goal_classes: 'm-', goal_road: 'm', members: page, members_total: ids(lane).length, members_next: next },
      detail_revision: revision.repeat(64), cursor: `${lane}-${revision}`, events: [], events_total: 0, updates: [], work_index: { available: true }, explicit_member_positions: {},
      ...(options.withSlices ? { slices: [], slice_links: {} } : {}) };
    return held && !options.withSlices ? new Promise(resolve => held.push(() => resolve(reply))) : Promise.resolve(reply);
  };
  let card = null, questions = null;
  const reads = createLaneReads({ show, document: window.document, needed: lane => !!(card?.showsLane(lane.lane_id)) });
  reads.updateInventory(inventory());
  const notifications = () => asked.map((id, n) => ({ notification_id: `notice-${n}`, producer: 'agent_question.v1', state: 'open', severity: 'info', created_at: '2026-12-20T12:00:00Z',
      title: `Question ${n}`, body: 'Choose.', actions: [{ kind: 'yes_no' }], question: { question_id: `q-${n}`, producer_stream_id: 'fixture:lead', response_mode: 'single_choice',
        options: [{ label: 'Yes', value: 'yes' }], state: 'open', answer: null, snoozed_until: asleep.includes(n) ? new Date(Date.now() + 3600000).toISOString() : null, spec_id: id } }));
  questions = createQuestions({ document: window.document, inventory: inventory(), laneReads: reads, storage: null, notifications: notifications() });
  card = mountLanesCard(root, { getState: () => ({ inventory: inventory(), current: true }), reads, questions, visible: () => onScreen });
  questions.subscribe(() => card.render());
  t.after(() => { card.destroy(); questions.dispose(); window.close(); });
  const places = []; // at every draw
  questions.subscribe(snapshot => places.push(...snapshot.list.map(item => item.placement.kind)));
  return {
    calls, card, questions, reads, places, root, specId,
    place: id => { const { list, snoozed } = questions.getSnapshot(); return [...list, ...snoozed].find(item => item.id === id).placement; },
    later(...numbers) { asleep = numbers; questions.update({ notifications: notifications() }); },
    move(id, lane) { moved.set(id, lane); },
    serve(next) { service = next; },
    /** What most pushes are: somebody's presence changed, nothing of the lanes. */
    presence() { seat = seat === 'working' ? 'idle' : 'working'; calls.length = 0; reads.updateInventory(inventory()); questions.update({ inventory: inventory() }); },
    lanesRead: () => [...new Set(calls.map(call => call.lane))],
    /** The service comes back, every lane has changed, and it knows none of the cursors this page holds. */
    restart() { revision = revision === 'a' ? 'b' : 'c'; calls.length = 0; reads.disconnected(); reads.updateInventory(inventory()); questions.update({ inventory: inventory() }); card.render(); },
    seat(shown) { onScreen = shown; card.visibilityChanged(); },
    tab(state) { visibility = state; window.document.dispatchEvent(new window.Event('visibilitychange')); },
    hold() { held = []; },
    release() { const waiting = held; held = null; for (const answer of waiting) answer(); },
    async visitAll() { for (const lane of LANES) { card.openLane(lane); await settle(); } },
    text: () => root.textContent,
  };
}

test('with the lane list on screen no lane is read after a restart, and a lane opened then waits for its new read', async t => {
  const page = mount(t);
  await page.visitAll();
  assert.deepEqual(page.lanesRead(), LANES);
  page.card.back(); await settle();
  page.restart(); await settle();
  assert.deepEqual(page.calls, []);
  assert.equal(page.reads.getRead('barn', 'goals').reply, null);
  assert.deepEqual(page.reads.lastGoals('barn').map(goal => goal.title), ['Goal barn'], 'its goals can still be linked by name');
  page.hold();
  page.card.openLane('barn');
  assert.ok(page.root.querySelector('[data-testid="next-lanes-lane-loading"]'), 'loading, as when first opened');
  assert.equal(page.text().includes('item 9 a'), false, 'nothing of the earlier state');
  assert.equal(page.calls.find(call => call.membersLimit === 32).changedAfter, 'barn-a', 'the lane asks for the changes since its last reply');
  page.release(); await settle();
  assert.equal(page.root.querySelector('[data-testid="next-lanes-lane-loading"]'), null);
  assert.equal(page.reads.getRead('barn', 'members').status, 'held');
  assert.deepEqual(page.lanesRead(), ['barn']);
});

test('the lane on screen is read again after a restart, the others are not', async t => {
  const page = mount(t);
  await page.visitAll();
  page.restart(); await settle();
  assert.deepEqual(page.lanesRead(), ['yard']);
  assert.equal(page.reads.getRead('yard', 'members').detailRevision, 'b'.repeat(64));
  assert.equal(page.reads.getRead('quay', 'members').reply, null);
});

test('a lane page behind another face is not read, and is not drawn from its earlier state when it comes back', async t => {
  const page = mount(t);
  await page.visitAll();
  page.seat(false);
  page.restart(); await settle();
  assert.deepEqual(page.calls, []);
  page.hold();
  page.seat(true);
  assert.ok(page.root.querySelector('[data-testid="next-lanes-lane-loading"]'));
  page.release(); await settle();
  assert.deepEqual(page.lanesRead(), ['yard']);
  assert.equal(page.root.querySelector('[data-testid="next-lanes-lane-loading"]'), null);
  // The same again at a revision this page already asked for once.
  page.seat(false); page.restart(); await settle(); page.seat(true); await settle();
  assert.deepEqual(page.lanesRead(), ['yard']);
});

const other = ['spec-mill-09', 'spec-mill-11']; // two questions in one lane: its preview shows the first only

test('questions keep their lanes over a restart and no lane is read for them', async t => {
  const page = mount(t, { asked: other });
  await page.visitAll();
  page.card.back(); await settle();
  assert.deepEqual([page.place('q-0').laneId, page.place('q-1').laneId], ['mill', 'mill']);
  page.places.length = 0;
  page.restart(); await settle();
  assert.deepEqual([page.place('q-0').laneId, page.place('q-1').laneId], ['mill', 'mill']);
  assert.deepEqual([...new Set(page.places)], ['lane_goal'], 'never without its place meanwhile');
  page.presence(); page.presence(); page.tab('hidden'); page.presence(); page.tab('visible'); await settle();
  assert.deepEqual(page.calls, []);
});

for (const [where, lane] of [['another lane', 'barn'], ['no lane', null]]) test(`an item that goes to ${where} takes its question along at once: place, lane count and heading`, async t => {
  const page = mount(t, { asked: other });
  const host = page.root.ownerDocument.createElement('div');
  page.root.after(host);
  page.questions.mountCard(host);
  page.questions.showQuestion('q-1');
  await page.visitAll();
  page.card.back(); await settle();
  assert.match(host.querySelector('.nq-source button').textContent, /^Lane mill/);
  page.move('spec-mill-11', lane || 'nowhere');
  page.presence(); // one push is enough, also one that leaves every lane's revision as it was
  assert.equal(page.place('q-1').laneId, lane || undefined);
  const { byLane, openCount } = page.questions.getSnapshot();
  assert.deepEqual([byLane.get('mill').length, byLane.get('barn')?.length, openCount], [1, lane ? 1 : undefined, 2]);
  assert.equal(host.querySelector('.nq-source button')?.textContent.startsWith('Lane barn'), lane ? true : undefined);
  await settle();
  assert.deepEqual(page.calls, [], 'although the page still holds the former lane\'s whole read');
  assert.equal(host.querySelector('.next-question-retry'), null);
});

test('a question in Later opens at the lane its item moved to, without a request', async t => {
  const page = mount(t, { asked: ['spec-mill-11'] });
  page.later(0);
  const host = page.root.ownerDocument.createElement('div');
  page.root.after(host);
  page.questions.mountCard(host);
  page.move('spec-mill-11', 'barn');
  page.restart(); await settle();
  page.questions.openCard(); await settle();
  host.querySelector('.nq-row.is-later').click(); await settle();
  assert.match(host.querySelector('.nq-source button').textContent, /^Lane barn/);
  assert.deepEqual(page.calls, []);
  assert.equal(page.questions.getSnapshot().openCount, 0);
});

test('a service that has just started and does not know yet leaves the places as they were, until its next list', async t => {
  const page = mount(t, { asked: other });
  page.move('spec-mill-11', 'barn');
  page.serve('starting');
  page.restart(); await settle();
  assert.equal(page.place('q-1').laneId, 'mill');
  page.serve('names');
  page.presence(); await settle();
  assert.equal(page.place('q-1').laneId, 'barn');
  assert.deepEqual(page.calls, []);
});

test('an older service: the previews and the lane on screen place a question, nothing said earlier counts, and no lane is asked', async t => {
  const page = mount(t, { asked: other });
  page.serve('older');
  page.restart(); await settle();
  assert.deepEqual([page.place('q-0').laneId, page.place('q-1').kind], ['mill', 'unplaced'], 'the preview shows the first only');
  page.presence(); page.tab('hidden'); page.presence(); page.tab('visible'); await settle();
  page.questions.openCard(); page.questions.showQuestion('q-1'); await settle();
  assert.deepEqual(page.calls, []);
  page.card.openLane('mill'); await settle();
  assert.deepEqual([page.place('q-1').laneId, page.place('q-1').goalTitle], ['mill', 'Goal mill']);
  assert.deepEqual(page.lanesRead(), ['mill'], 'read because it is on screen');
  page.card.openLane('quay'); await settle();
  page.move('spec-mill-11', 'barn');
  page.restart(); await settle();
  assert.equal(page.place('q-1').laneId, 'barn', 'by its new lane\'s preview; the former lane\'s earlier read no longer counts');
  assert.deepEqual(page.lanesRead(), ['quay']);
});

test('a place the service took away does not come back with an older service', async t => {
  const page = mount(t, { asked: other });
  await page.visitAll();
  page.move('spec-mill-11', 'nowhere');
  page.presence();
  assert.equal(page.place('q-1').kind, 'unplaced', 'the lane\'s whole read still held');
  page.card.back(); await settle();
  page.serve('older');
  page.restart(); await settle();
  assert.deepEqual([page.place('q-0').laneId, page.place('q-1').kind], ['mill', 'unplaced']);
  assert.deepEqual(page.calls, []);
});

test('a browser tab that was hidden during the restart reads only the lane on screen when it returns', async t => {
  const page = mount(t);
  await page.visitAll();
  page.tab('hidden');
  page.restart(); await settle();
  const whileHidden = page.calls.filter(call => !call.withSlices).length;
  page.tab('visible'); await settle();
  assert.equal(whileHidden, 0);
  assert.deepEqual(page.lanesRead(), ['yard']);
  page.card.openLane('quay'); await settle();
  assert.equal(page.reads.getRead('quay', 'members').detailRevision, 'b'.repeat(64));
});
