'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountLanesCard } = require('../renderer/next/lanes');
const { applyWorkLanesFrame, emptyWorkLanesInventory } = require('../pentacle-chat-core/src/services/workLanes.ts');
const fixture = require('../pentacle-chat-core/tests/fixtures/work-lanes-inventory.json');

const source = fixture.inventory_frame.lanes.find(lane => lane.lane_id === 'wl-active-0002');
const LEAD_HEALTH = /lead lost|lead offline|lead idle|lead working|no visible lead/i;

function mount(t, patch, state = {}) {
  const inventory = applyWorkLanesFrame(emptyWorkLanesInventory(),
    { ...fixture.inventory_frame, lanes: [{ ...source, members: [], ...patch }] });
  const { window } = new JSDOM('<div id="root"></div>');
  const root = window.document.querySelector('#root');
  // The page shows ownership only after the members read, including a held reply while offline.
  const reply = {
    type: 'work_lanes.show.ok', lane: { lane_id: source.lane_id, version: source.version },
    members: [], members_total: 0,
  };
  const reads = {
    getRead: (id, kind) => id === source.lane_id && kind === 'members' ? { status: 'held', reply } : null,
  };
  const control = mountLanesCard(root, { getState: () => ({ inventory, ...state }), reads });
  t.after(() => { control.destroy(); window.close(); });
  return { root, control, card: () => root.querySelector('.next-lanes-card-wrap') };
}

test('lane cards and pages say the lifecycle and nothing about the health of a lead', t => {
  const lead = { ...source.lead, status: 'closed', presence: { ...source.lead.presence, online: false } };
  // A moving goal keeps the full card visible even with no lead. Paused and parked lanes fold.
  for (const [patch, word, fold] of [
    [{ state: 'active', parked: null, goal_counts: [1, 0, 0, 0] }, 'In progress'],
    [{ state: 'paused', parked: null }, 'Paused', 'quiet'],
    [{ state: 'blocked', parked: null, goal_counts: [1, 0, 0, 0] }, 'Blocked'],
    [{ state: 'paused', parked: fixture.parked_v1.inventory_frame.lanes[0].parked }, 'Parked', 'parked'],
  ]) for (const seat of [null, lead]) {
    const u = mount(t, { ...patch, lead: seat, state_reason: 'lead_lost', activity: 'waiting_on_you' });
    if (fold) u.root.querySelector(`[data-testid="next-lanes-fold-${fold}"]`).click();
    const row = fold ? u.root.querySelector('.next-lanes-fold-row') : u.card();
    assert.equal(row.dataset.laneId, source.lane_id);
    if (!fold) assert.equal(row.querySelector('.next-lanes-card-line').textContent, word);
    assert.doesNotMatch(row.textContent, LEAD_HEALTH, word);
    assert.doesNotMatch(row.textContent, /Waiting on you/, 'activity alone asks for nothing');
    assert.equal(row.querySelector('[aria-label="Needs your answer"]'), null);
    u.control.openLane(source.lane_id);
    assert.equal(u.root.querySelector('.next-lanes-crumb-sub').textContent.split(' · ')[0], word);
    assert.doesNotMatch(u.root.textContent, LEAD_HEALTH, word);
    assert.doesNotMatch(u.root.textContent, /Waiting on you/);
  }
});

test('a lane page names the owning thread and, apart from it, whoever is carrying it out', t => {
  const thread = 'thr-' + 'b'.repeat(32);
  for (const [executor, shown] of [[null, 'Unassigned'], [{ stream_id: 'sample:replacement', generation: 'g2' }, 'sample:replacement']]) {
    for (const current of [true, false]) {
      const u = mount(t, { accountable_thread_id: thread, executor }, { current });
      u.control.openLane(source.lane_id);
      assert.equal(u.root.querySelector('.next-lanes-index-banner')?.textContent, current ? undefined : 'Last known state');
      assert.equal(u.root.querySelector('.lane-ownership').textContent, `Thread ${thread} · ${shown}`);
    }
  }
});

test('markup in a lane title is shown as text', t => {
  const u = mount(t, { title: '<img src=x onerror=alert(1)>' });
  assert.equal(u.card().querySelector('.next-lanes-row-title').textContent, '<img src=x onerror=alert(1)>');
  assert.equal(u.root.querySelector('img, script'), null);
  u.control.openLane(source.lane_id);
  assert.equal(u.root.querySelector('img, script'), null);
});
