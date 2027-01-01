'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { frame } = require('../renderer/next/atrium/roster');
const display = require('../pentacle-atrium/src/frame');
const { stable } = require('../pentacle-atrium/src/layout');
const { dashboardChoices } = require('../renderer/next/dashboard_choices');
// The rooms the pinned display makes of a session list.
const project = (input) => display.project(frame(input));
const lane = (id) => ({ lane_id: id, title: id, state: 'active', members: [] });
const row = (id, lane_id, roles, hold = null) => ({
  stream_id: id,
  session_generation: 'g',
  working: true,
  atrium: { lane_id, roles, hold },
});
const persons = (rooms) => rooms.flatMap((r) => r.crew);
test('desktop menu observes width, active slot and hidden boards', () => {
  assert.ok(!dashboardChoices(599, null).some((b) => b.atrium));
  assert.ok(!dashboardChoices(900, null, { hiddenBoards: ['atrium'] }).some((b) => b.atrium));
  assert.ok(dashboardChoices(600, 'atrium:').some((b) => b.atrium && b.active));
});
test('desk proxy, sleeping authority, thread lead and review helper each appear once', () => {
  const sessions = [
    { stream_id: 'proxy', session_kind: 'assistant_composite' },
    row('desk', null, ['desk']),
    { ...row('advice', null, ['advisor']), role: 'lead', visibility: 'hidden', working: false },
    row('owner', 'a', ['thread_lead', 'lane_lead']),
    { ...row('qa', 'a', ['helper', 'reader']), parent_stream_id: 'owner' },
    row('thread', null, ['thread_lead']),
    { ...row('qa', 'a', ['reader', 'helper']), parent_stream_id: 'owner', session_generation: 'new' },
    { ...row('gone', 'a', ['worker']), closed_at: 'yes' },
  ];
  const rooms = project({ lanes: [lane('a')], sessions });
  const [owner, reader] = rooms[0].crew;
  assert.equal(owner.role, 'lane_lead');
  assert.ok(owner.thread);
  assert.equal(reader.role, 'reader');
  assert.match(reader.id, /new/);
  assert.deepEqual(
    rooms[1].crew.map((p) => p.role),
    ['desk', 'advisor', 'thread_lead'],
  );
  assert.equal(rooms[1].crew[1].state, 'idle');
  sessions[2].working = true;
  assert.equal(project({ sessions, lanes: [lane('a')] })[1].crew[1].state, 'working');
});
test('hold wins over activity and a lost connection sends no rooms', () => {
  const states = ['waiting', 'limited', 'stopped', null];
  const sessions = states.map((h, i) => row('s' + i, null, ['worker'], h));
  const people = persons(project({ sessions }));
  assert.deepEqual(
    people.map((p) => p.state),
    ['waiting', 'limited', 'stopped', 'working'],
  );
  assert.deepEqual(
    people.map((p) => p.question),
    [true, false, false, false],
  );
  assert.equal(project({ sessions, connected: false }), null, 'the display keeps its last rooms');
});
test('legacy fallback refuses ambiguous membership, missing parents and stale generation', () => {
  const a = lane('a'),
    b = lane('b');
  a.lead = { stream_id: 'owner', generation: 'g', qualifies: true };
  for (const l of [a, b]) l.members = [{ seats: [{ stream_id: 'dual' }, { stream_id: 'ghost' }] }];
  const sessions = [
    { stream_id: 'owner', session_generation: 'g' },
    { stream_id: 'child', parent_stream_id: 'owner' },
    { stream_id: 'dual' },
    { stream_id: 'unplaced', parent_stream_id: 'missing' },
    { stream_id: 'loop', parent_stream_id: 'loop' },
  ];
  const rooms = project({ lanes: [a, b], sessions });
  assert.deepEqual(
    rooms.map((r) => r.crew.length),
    [2, 0, 3],
  );
  sessions[0].session_generation = 'new';
  assert.deepEqual(
    project({ lanes: [a, b], sessions }).map((r) => r.crew.length),
    [0, 0, 5],
  );
});
test('rename and pause preserve identity. Removal and reassignment keep the agent visible', () => {
  const a = lane('a'),
    b = lane('b'),
    sessions = [row('person', 'a', ['planner'])];
  const current = project({ lanes: [a, b], sessions });
  const next = stable(current, project({ lanes: [b, { ...a, state: 'paused', title: 'Studio' }], sessions }));
  assert.equal(next[0].title, 'Studio');
  assert.deepEqual(next[0].crew, current[0].crew);
  const gone = project({ lanes: [b, { ...a, state: 'done' }], sessions });
  assert.equal(gone[1].id, 'commons');
  assert.equal(gone[1].crew.length, 1);
  sessions[0].atrium.lane_id = 'b';
  assert.equal(project({ lanes: [b], sessions })[0].crew.length, 1);
});
test('the composite is never an extra agent, even before the bound desk arrives', () => {
  for (const field of ['role', 'session_kind']) {
    const proxy = { stream_id: 'proxy', [field]: 'assistant_composite' };
    assert.deepEqual(project({ sessions: [proxy] }), []);
    const desk = row('bound', null, ['desk']);
    assert.deepEqual(
      persons(project({ sessions: [proxy, desk] })).map((p) => p.role),
      ['desk'],
    );
  }
});

test('a lane without a title still shows its agents, and its icon chooses the room', () => {
  const [room] = project({ lanes: [{ ...lane('a'), title: undefined, icon: 'key' }], sessions: [row('one', 'a', ['worker'])] });
  assert.deepEqual([room.title, room.icon, room.lane, room.crew.length], ['', 'key', 'a', 1]);
});

test('the pinned display is the exact upstream tree and version', () => {
  const pin = require('../config/pentacle-atrium-pin.json');
  const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
  // The same tree identity Git records, read from the files so an edit is caught before a commit.
  const hash = (type, body) => crypto.createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest();
  const tree = (dir) => hash('tree', Buffer.concat(fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => !['node_modules', 'dist'].includes(e.name))
    .map((e) => ({ e, key: e.name + (e.isDirectory() ? '/' : '') })).sort((a, b) => (a.key < b.key ? -1 : 1))
    .map(({ e }) => Buffer.concat([Buffer.from((e.isDirectory() ? '40000 ' : '100644 ') + e.name + '\0'),
      e.isDirectory() ? tree(path.join(dir, e.name)) : hash('blob', fs.readFileSync(path.join(dir, e.name)))]))));
  assert.equal(tree(path.join(__dirname, '..', pin.path)).toString('hex'), pin.tree);
  assert.equal(require('../pentacle-atrium/package.json').version, pin.version);
});
