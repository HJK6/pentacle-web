'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SCENARIOS, scenarioBatches } = require('./e2e/lib/web_scenarios');
const { waitForWrapLayout } = require('./e2e/lib/wrap_paste_scenario');

test('the full production browser gate retains its reviewed scenarios and order', () => {
  const expected = fs.readFileSync(path.join(__dirname, 'fixtures/web_scenarios.txt'), 'utf8').trim().split('\n');
  assert.equal(new Set(expected).size, 120);
  assert.deepEqual(SCENARIOS.map(([name]) => name), expected);
  for (const [name, run] of SCENARIOS) assert.equal(typeof run, 'function', name);
});

test('the installed client gets a fresh daemon in full and focused runs', () => {
  const names = SCENARIOS.map(([name]) => name);
  const seam = 'installed-client-seam';
  assert.deepEqual(scenarioBatches([]), [names.filter(name => name !== seam), [seam]]);
  assert.deepEqual(scenarioBatches([seam, 'closed-chat-slot']), [['closed-chat-slot'], [seam]]);
  assert.deepEqual(scenarioBatches([seam]), [[seam]]);
  assert.deepEqual(scenarioBatches(['next-question-answer']), [['next-question-answer']]);
});

test('wrap proof waits for the requested pane and two matching transcript sizes', async () => {
  const { runInNewContext } = require('node:vm');
  // The viewport can change before the pane. Only the last two transcript sizes agree at the target.
  for (const [width, height, flexBasis, oldPane, target] of [[390, 844, '', 432, 390], [1440, 900, '432px', 390, 432]]) {
    const samples = [[oldPane, 400], [oldPane, 400], [target, 340], [target, 360], [target, 360]];
    const session = { async eval(expression) {
      const [paneWidth, clientWidth] = samples.shift();
      const pane = { style: { flexBasis }, getBoundingClientRect: () => ({ width: paneWidth }) };
      const thread = { closest: () => pane, clientWidth, clientHeight: 640 };
      return runInNewContext(expression, { innerWidth: width, innerHeight: height, document: { querySelector: () => thread } });
    } };
    await waitForWrapLayout({ session, cdp: { sleep: async () => {} }, timeoutMs: 1000 }, '.thread', width, height);
    assert.equal(samples.length, 0);
  }
});

test('wrap proof reports a layout that never settles within the deadline', async () => {
  const session = { eval: async () => null };
  await assert.rejects(waitForWrapLayout({ session, cdp: { sleep: () => new Promise(resolve => setImmediate(resolve)) },
    timeoutMs: 1 }, '.thread', 390, 844), /timed out waiting for .*390.*844/);
});

const { installLinkedChatFixture } = require('./e2e/lib/next_linked_chat');

function linkedPage({ connected = 0, listed = 0, rendered = 0, hidden = false, list = false } = {}) {
  let now = 0;
  const events = [];
  class Socket {
    static OPEN = 1;
    get readyState() { return Number(now >= connected); }
    dispatchEvent({ data }) {
      if (now < connected || now < listed) throw new Error('premature fixture notice');
      events.push(JSON.parse(data).args[0].notification.state);
    }
  }
  const window = { WebSocket: Socket, PentacleChatStore: { getState: () => ({
    sessions: [{ stream_id: now >= listed ? 'local:target' : 'local:other' }],
  }) } };
  const heading = { closest: () => hidden, click: () => events.push('click') };
  const document = { querySelector(selector) {
    if (list && selector.includes('next-question-row-browser-fixture-chat-1') && now >= 50)
      return { click: () => events.push('row') };
    if (selector.includes('next-question-heading-browser-fixture-chat-1') && now >= rendered) return heading;
    return null;
  } };
  const { runInNewContext } = require('node:vm');
  runInNewContext('(' + installLinkedChatFixture.toString() + ')()', {
    window, document, URL, MessageEvent, location: { href: 'https://fixture.invalid' },
    performance: { now: () => now }, setTimeout(fn, ms) { now += ms; fn(); },
  });
  new window.WebSocket('/cc');
  return { open: async () => window.__fixtureOpenLinkedChat('local:target', true), events };
}

test('the linked chat waits for its socket, target and heading without repeating the question or click', async () => {
  for (const delay of [{}, { connected: 50 }, { listed: 100 }, { rendered: 200 }, { list: true, rendered: 200 }]) {
    const page = linkedPage(delay);
    assert.equal(await page.open(), true);
    assert.deepEqual(page.events, delay.list ? ['open', 'row', 'click', 'closed'] : ['open', 'click', 'closed']);
  }
});

test('a missing linked chat prerequisite reports which one and never clicks', async () => {
  for (const [state, reason, events] of [
    [{ connected: Infinity }, /socket/, []],
    [{ listed: Infinity }, /inventory/, []],
    [{ rendered: Infinity }, /heading/, ['open', 'closed']],
    [{ hidden: true }, /hidden/, ['open', 'closed']],
  ]) {
    const page = linkedPage(state);
    await assert.rejects(page.open(), reason);
    assert.deepEqual(page.events, events);
  }
});
