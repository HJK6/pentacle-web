'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startBoardData } = require('../renderer/next/hosted_dashboards');

// Web uses this lifecycle for embedded catalog boards. A synthetic adapter
// exercises the production timer without enabling any additional board actions.
function setup() {
  const reads = [], updates = [], unmounted = [], cleared = [];
  const timers = new Map();
  const mount = () => ({ container: { replaceChildren() { cleared.push(this); } } });
  const mounted = { refs: mount() };
  const board = {
    pollInterval: 30000,
    pollFn: refs => new Promise((resolve, reject) => reads.push({ refs, resolve, reject })),
    update: (refs, data) => updates.push({ refs, data }),
    unmount: refs => unmounted.push(refs),
  };
  const stop = startBoardData(board, mounted, mount, {
    setInterval(fn, ms) { timers.set(fn, ms); return fn; },
    clearInterval(fn) { timers.delete(fn); },
  });
  assert.equal(timers.size, 1);
  const [tick, delay] = timers.entries().next().value;
  assert.equal(delay, 30000);
  return { reads, updates, unmounted, cleared, mounted, stop, tick, timers };
}

test('one immediate poll, no overlapping reads, no late updates after closing or replacing a board', async () => {
  const first = setup();
  assert.equal(first.reads.length, 1);
  await first.tick();
  assert.equal(first.reads.length, 1);
  first.reads[0].resolve({ value: 1 });
  await Promise.resolve();
  assert.deepEqual(first.updates, [{ refs: first.mounted.refs, data: { value: 1 } }]);

  const pending = first.tick();
  assert.equal(first.reads.length, 2);
  first.stop();
  assert.equal(first.timers.size, 0);
  const second = setup();
  second.reads[0].resolve({ value: 2 });
  first.reads[1].resolve({ value: 3 });
  await pending;
  await first.tick(); // A callback already queued before cancellation.
  assert.equal(first.reads.length, 2);
  assert.equal(first.updates.length, 1);
  assert.deepEqual(second.updates, [{ refs: second.mounted.refs, data: { value: 2 } }]);
  second.stop();
  assert.equal(second.timers.size, 0);
});

for (const failure of ['reply', 'rejection']) {
  test('poll ' + failure + ' with an error remounts once before the next read', async () => {
    const h = setup();
    const prior = h.mounted.refs;
    if (failure === 'reply') h.reads[0].resolve({ error: 'unavailable' });
    else h.reads[0].reject(new Error('synthetic failure'));
    await Promise.resolve();
    assert.equal(h.updates.length, 0);
    const pending = h.tick();
    assert.deepEqual(h.unmounted, [prior]);
    assert.deepEqual(h.cleared, [prior.container]);
    assert.notEqual(h.mounted.refs, prior);
    assert.equal(h.reads[1].refs, h.mounted.refs);
    h.reads[1].resolve({ value: 1 });
    await pending;
    assert.deepEqual(h.updates, [{ refs: h.mounted.refs, data: { value: 1 } }]);
    h.stop();
  });
}
