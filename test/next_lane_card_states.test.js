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
  const control = mountLanesCard(root, { getState: () => ({ inventory, ...state }) });
  t.after(() => { control.destroy(); window.close(); });
  root.querySelector('.next-lanes-parked-toggle')?.click();
  return { root, control, card: () => root.querySelector('.next-lanes-card-wrap') };
}

test('a lane card says its lifecycle and nothing about the health of a lead', t => {
  const lead = { ...source.lead, status: 'closed', presence: { ...source.lead.presence, online: false } };
  for (const [patch, word] of [
    [{ state: 'active', parked: null }, 'In progress'],
    [{ state: 'paused', parked: null }, 'Paused'],
    [{ state: 'blocked', parked: null }, 'Blocked'],
    [{ state: 'paused', parked: { at: '2026-10-07', reason: 'Later' } }, 'Parked'],
  ]) for (const seat of [null, lead]) {
    const u = mount(t, { ...patch, lead: seat, state_reason: 'lead_lost', activity: 'waiting_on_you' });
    assert.equal(u.card().querySelector('.next-lanes-state').textContent, word);
    assert.doesNotMatch(u.card().textContent, LEAD_HEALTH, word);
    assert.doesNotMatch(u.card().textContent, /Waiting on you/, 'activity alone asks for nothing');
  }
});

test('a lane page names the owning thread and, apart from it, whoever is carrying it out', t => {
  const thread = 'thr-' + 'b'.repeat(32);
  for (const [executor, shown] of [[null, 'Unassigned'], [{ stream_id: 'sample:replacement', generation: 'g2' }, 'sample:replacement']]) {
    for (const current of [true, false]) {
      const u = mount(t, { accountable_thread_id: thread, executor }, { current });
      u.control.openLane(source.lane_id);
      assert.equal(u.root.querySelector('.lane-ownership').textContent,
        `Thread ${thread} · ${current ? '' : 'Last known · '}${shown}`);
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
