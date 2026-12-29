'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, assistant, settle } = require('./helpers/next_real_shell');
const fixture = require('../pentacle-chat-core/tests/fixtures/work-lanes-inventory.json');

const ids = fixture.inventory_frame.lanes.map(lane => lane.lane_id);
const frame = (keep = ids) => {
  const lanes = fixture.inventory_frame.lanes.filter(lane => keep.includes(lane.lane_id));
  return { ...fixture.inventory_frame, lanes, counts: { ...fixture.inventory_frame.counts, open: lanes.length } };
};

async function boot(t, snapshot = {}) {
  const app = openApp(t, { cc: {
    getChatStreamState: async () => ({ connected: true, state_version: 1, sessions: [assistant], events: [], ...snapshot }),
    workLanesShow: async () => ({ ok: false }),
  } });
  await settle();
  const atlas = app.$('.rail [aria-label="Atlas"]');
  atlas.click();
  if (app.$('.lanes-card').hidden) atlas.click();
  assert.equal(app.$('.lanes-card').hidden, false);
  assert.equal(app.$('.lanes-face').hidden, false);
  app.lanes = () => {
    for (const fold of ['quiet', 'parked']) {
      app.$(`.lanes-face [data-testid="next-lanes-fold-${fold}"][aria-expanded="false"]`)?.click();
    }
    return app.$$('.lanes-face .next-lanes-home :is(.next-lanes-card-wrap, .next-lanes-fold-row)')
      .map(row => row.dataset.laneId).sort();
  };
  app.push = async value => { app.frame(value); await settle(); };
  return app;
}

test('the lane board fills from the first snapshot without waiting for a push', async t => {
  const app = await boot(t, { work_lanes: frame() });
  assert.deepEqual(app.lanes(), [...ids].sort());
});

test('pushed lanes appear, a completed one leaves, and an older snapshot cannot bring back old lanes', async t => {
  const app = await boot(t);
  assert.deepEqual(app.lanes(), []);
  assert.equal(app.$('.lanes-face [data-testid="next-lanes-index-banner"]'), null);
  await app.push({ ...frame(), state_version: 1 });
  assert.deepEqual(app.lanes(), [...ids].sort());
  const open = ids.filter(id => id !== 'wl-active-0002');
  await app.push({ ...frame(open), state_version: 1 });
  assert.deepEqual(app.lanes(), [...open].sort());

  await app.push({ type: 'snapshot', connected: true, sessions: [assistant], events: [], state_version: 3, work_lanes: frame(open) });
  await app.push({ type: 'snapshot', connected: true, sessions: [assistant], events: [], state_version: 2, work_lanes: frame() });
  assert.deepEqual(app.lanes(), [...open].sort());
  await app.push({ type: 'snapshot', connected: true, sessions: [assistant], events: [], state_version: 4, work_lanes: frame(ids.slice(0, 1)) });
  assert.deepEqual(app.lanes(), ids.slice(0, 1));
});

test('after a lost connection the last known lanes stay until a fresh snapshot brings new ones', async t => {
  const app = await boot(t, { work_lanes: frame(['wl-active-0002']) });
  const banner = () => app.$('.lanes-face [data-testid="next-lanes-index-banner"]')?.textContent;
  assert.equal(banner(), undefined);
  await app.push({ connected: false, state_version: 2 });
  assert.equal(banner(), 'Last known state');
  await app.push({ ...frame(), state_version: 2 });
  assert.deepEqual(app.lanes(), ['wl-active-0002'], 'a push while disconnected is not taken');
  await app.push({ connected: true, state_version: 3 });
  assert.deepEqual(app.lanes(), ['wl-active-0002']);
  assert.equal(banner(), 'Last known state');
  await app.push({ connected: true, state_version: 4, work_lanes: frame() });
  assert.equal(banner(), undefined);
  assert.deepEqual(app.lanes(), [...ids].sort());
});

test('a lane link opens that lane\'s page once the lanes arrive', async t => {
  const app = openApp(t, { cc: {
    getChatStreamState: async () => ({ connected: true, state_version: 1, sessions: [assistant], events: [] }),
    workLanesShow: async () => ({ ok: false }),
  }, configure: window => {
    window.history.replaceState(null, '', '/?lane=wl-blocked-0001');
    // Reduced motion: the page transition otherwise keeps asking for frames after the window closes.
    window.matchMedia = query => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} });
  } });
  await settle();
  const page = () => app.$('.lanes-face .next-lanes-head-lane .next-lanes-hero-title')?.textContent;
  assert.equal(page(), undefined);
  app.frame({ ...frame(), state_version: 1 });
  await settle();
  assert.equal(app.$('.lanes-card').hidden, false);
  assert.equal(page(), 'Sample daemon deploy');
  const banner = () => app.$('.lanes-face [data-testid="next-lanes-index-banner"]')?.textContent;
  assert.equal(banner(), undefined);
  app.frame({ connected: false, state_version: 2 });
  await settle();
  assert.equal(page(), 'Sample daemon deploy');
  assert.equal(banner(), 'Last known state');
  app.frame({ connected: true, state_version: 3 });
  await settle();
  assert.equal(banner(), 'Last known state');
  app.frame({ connected: true, state_version: 4, work_lanes: frame() });
  await settle();
  assert.equal(page(), 'Sample daemon deploy');
  assert.equal(banner(), undefined);
});

test('a disconnected board keeps the work index timestamp beside the warning', async t => {
  const work_index = { available: false, root_configured: true, snapshot_at: '2026-12-15T05:00:00Z' };
  const app = await boot(t, { work_lanes: { ...frame(), work_index } });
  await app.push({ connected: false, state_version: 2 });
  assert.equal(app.$('.lanes-face [data-testid="next-lanes-index-banner"]').textContent,
    'Last known state — DATA AS OF 2026-12-15T05:00:00Z');
});
