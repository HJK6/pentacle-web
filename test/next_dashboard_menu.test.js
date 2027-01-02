'use strict';

// The real Web entry with a catalog dashboard: the menu and the open board across catalog rereads.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const entry = require.resolve('../renderer/next/entry');
const entryRequire = createRequire(entry);
const laneCore = require('../pentacle-chat-core/src/services/workLanes.ts');
const loaderApi = require('../renderer/dashboards/catalog_loader');
const hosted = require('../renderer/next/hosted_dashboards');

const flush = async (turns = 10) => { for (let i = 0; i < turns; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const NAME = '<img src=x onerror=alert(1)>';
const catalog = visible => ({ schema_version: 1, catalog_version: '0.0.1+example', package: { repo: 'example', commit: 'a'.repeat(40) },
  requires: { host_api: 2 }, boards: [{ id: 'example-board', name: NAME, kind: 'web-adapter', visible,
    web: { script: 'web/example-board.js', sha256: 'a'.repeat(64) } }] });

// `server.body` is the published catalog asset; `authMode` is what the host's config read answers.
function openPage(t) {
  const dom = new JSDOM('<main id="app"></main>', { url: 'https://fixture.invalid/next/', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  t.after(() => window.close());
  window.innerWidth = 1440;
  window.Map = Map;
  window.fetch = async url => {
    if (url !== '/api/config') throw new Error('offline page makes no network requests');
    return { ok: true, json: async () => ({ hostedDashboardAuthMode: server.authMode }) };
  };
  window.requestAnimationFrame = fn => setImmediate(fn);
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.HTMLElement.prototype.setPointerCapture = function () {};
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.__PENTACLE_CONFIG__ = { dashboards: { catalogSpecId: 'example__catalog' } };
  class Term { loadAddon() {} open() {} attachCustomKeyEventHandler() {} onData() {} write() {} dispose() {} }
  class Addon { fit() {} onContextLoss() {} }
  const rows = [{ stream_id: 'fixture:assistant', title: 'Assistant', visibility: 'default', session_kind: 'assistant_composite' }];
  window.PentacleChatCore = { ...laneCore, MAX_CHAT_ATTACHMENTS: 5 };
  const sharedView = require('./fixtures/shared_chat_view.cjs').installSharedChatView(window);
  window.PentacleChatView = { replaceTranscriptHtml: sharedView.replaceTranscriptHtml,
    renderTranscriptTimelineHtml: id => `<p>Transcript for ${id}</p>`, hydrateFileAttachments: async () => {} };
  const subscribers = [], frames = [];
  window.PentacleChatStore = {
    getState: () => ({ sessions: rows, drafts: {} }), getLimits: () => [], subscribe(fn) { subscribers.push(fn); }, getTurnPhase: () => 'idle',
    getTurnState: () => ({ phase: 'idle' }), getWorkingElapsedMs: () => null, canSendQueuedNow: () => false,
    selectSessionDetail: id => ({ transcriptItems: [{ id: 'row' }], toString: () => id }), applyFrame() {}, setFocusedChatStreams() {}, sendTurn() {},
  };
  const server = { visible: true, held: null, hold: false, reads: 0, body: null, authMode: 'unknown' };
  const policy = { tailnetSuffix: 'example.ts.net', pentacleOrigin: 'https://chat.example.ts.net' };
  window.cc = {
    getChatStreamState: async () => ({ connected: true, sessions: rows, hostedDashboardPolicy: policy }), promptList: async () => ({ ok: true, questions: [] }),
    onChatStreamFrame(fn) { frames.push(fn); }, onPtyData() {}, requestStreamEvents: async () => ({ ok: true }), chatSpawnCatalog: async () => ({ ok: false }),
    getBuild: async () => null,
    assetList: async () => {
      server.reads += 1;
      if (server.hold) await new Promise(resolve => { server.held = resolve; });
      return { assets: [{ asset_id: 'dashboard-catalog', content_type: 'dashboard-catalog', stream_id: 'fixture:owner' }] };
    },
    assetGet: async () => ({ ok: true, asset: { body: server.body ?? JSON.stringify(catalog(server.visible)) } }),
  };
  const board = { mounts: 0, unmounts: 0 };
  const append = window.document.head.appendChild.bind(window.document.head);
  window.document.head.appendChild = tag => {
    append(tag);
    // The host serves each version under its own path; the script registers that version's board.
    const version = decodeURIComponent((tag.getAttribute('src') || '').split('/')[3] || '');
    queueMicrotask(() => {
      window.DASHBOARDS.push({ id: 'example-board',
        mount(container) { board.mounts += 1; container.textContent = version === '0.0.1+example' ? 'Board content' : `Board ${version}`; return {}; },
        unmount() { board.unmounts += 1; } });
      tag.onload();
    });
    return tag;
  };
  window.Function('require', fs.readFileSync(entry, 'utf8'))(id => {
    if (id === './atrium/loader') return { loadAtrium(card, { read, openLane }) { board.atrium = read; board.openLane = openLane; return () => { delete board.atrium; }; } };
    if (id === '../web_cc') return { installWebCc() {} };
    if (id.startsWith('@xterm/')) return { Terminal: Term, FitAddon: Addon, Unicode11Addon: Addon, WebglAddon: Addon };
    // The bundled loader reads the page's window; here the page is this jsdom window.
    if (id === '../dashboards/modeler-3d') {
      window.DashboardCatalogLoader = loaderApi;
      const loaded = { exports: {} };
      window.Function('module', fs.readFileSync(require.resolve('../renderer/dashboards/modeler-3d'), 'utf8'))(loaded);
      return loaded.exports;
    }
    if (id === './hosted_dashboards') return { ...hosted, createHostedDashboards: options => hosted.createHostedDashboards(
      { ...options, loader: loaderApi.createLoader({ root: window, cc: window.cc, storage: null }) }) };
    return entryRequire(id);
  });
  const $ = css => window.document.querySelector(css);
  const menu = () => [...window.document.querySelectorAll('.popover:not([hidden]) .dashboard-choice')];
  return { frames, $, window, server, board, menu, redraw: () => subscribers.forEach(fn => fn()), openMenu: () => $('.rail [aria-label="Dashboards"]').click() };
}

test('an open catalog board stays mounted through a pending reread and closes once the catalog hides it', async t => {
  const page = openPage(t);
  await flush();
  const input = page.$('[data-pane=assistant] [data-next-message]');
  input.value = 'draft intact';
  input.dispatchEvent(new page.window.Event('input', { bubbles: true }));

  page.openMenu();
  await flush();
  assert.deepEqual(page.menu().map(row => row.textContent), ['Design', 'Atrium', NAME]);
  assert.equal(page.$('.popover img'), null, 'a catalog name is text');
  page.menu().find(row => row.textContent === NAME).click();
  await flush();
  const body = page.$('.hosted-body');
  assert.equal(page.$('.hosted-dashboard').hidden, false);
  assert.equal(page.$('.hosted-head h1').textContent, NAME);
  assert.equal(page.$('.hosted-head img'), null);
  assert.equal(body.textContent, 'Board content');
  const content = body.firstChild;

  page.server.hold = true;
  page.openMenu();
  await flush();
  page.redraw();
  await flush();
  assert.deepEqual(page.menu().map(row => row.textContent), ['Design', 'Atrium', NAME], 'the last catalog is listed while the reread is pending');
  assert.equal(body.firstChild, content);
  page.server.held();
  await flush();
  page.window.dispatchEvent(new page.window.Event('resize'));
  await flush();
  assert.equal(body.firstChild, content, 'neither an unchanged catalog nor a resize remounts the board');
  assert.deepEqual([page.board.mounts, page.board.unmounts], [1, 0]);

  page.openMenu();
  page.server.hold = false;
  page.server.visible = false;
  page.openMenu();
  await flush();
  assert.deepEqual(page.menu().map(row => row.textContent), ['Design', 'Atrium']);
  assert.equal(page.$('.hosted-dashboard').hidden, true);
  assert.deepEqual([page.board.mounts, page.board.unmounts], [1, 1]);
  assert.equal(page.$('[data-pane=assistant] [data-next-message]').value, 'draft intact');
});

async function choose(page, name) {
  page.openMenu();
  await flush();
  page.menu().find(row => row.textContent === name).click();
  await flush();
}

test('a republished catalog runs the new version when reopened, a rollback the old one, and a refused catalog leaves no board', async t => {
  const page = openPage(t);
  await flush();
  const input = page.$('[data-pane=assistant] [data-next-message]');
  input.value = 'draft intact';
  const publish = (version, hostApi = 2) => {
    const next = catalog(true);
    next.catalog_version = version;
    next.requires.host_api = hostApi;
    page.server.body = JSON.stringify(next);
  };
  const close = () => page.$('.hosted-head [aria-label="Close dashboard"]').click();
  const body = () => page.$('.hosted-body').textContent;
  // Opening the menu starts the reread; the board is chosen once it has answered.
  for (const [version, shown] of [['0.0.1+example', 'Board content'], ['0.0.2+example', 'Board 0.0.2+example'], ['0.0.1+example', 'Board content']]) {
    publish(version);
    await choose(page, NAME);
    assert.equal(body(), shown, version);
    close();
    await flush();
  }

  for (const refused of [() => publish('0.0.3+example', 3), () => { page.server.body = '{"schema_version": 1, "boards": ['; }]) {
    publish('0.0.1+example');
    await choose(page, NAME);
    assert.equal(page.$('.hosted-dashboard').hidden, false);
    refused();
    page.openMenu();
    await flush();
    assert.deepEqual(page.menu().map(row => row.textContent), ['Design', 'Atrium', 'Try again']);
    assert.equal(page.$('.hosted-dashboard').hidden, true, 'the open board of the old catalog is closed');
    assert.equal(body(), '');
    page.openMenu();
  }
  assert.equal(page.$('[data-pane=assistant] [data-next-message]'), input);
  assert.equal(input.value, 'draft intact');
});

test('a hosted view is refused until the host says identity mode, and closing either state leaves the chat as it was', async t => {
  const page = openPage(t);
  page.server.body = JSON.stringify({ ...catalog(true), boards: [{ id: 'example-hosted', name: 'Hosted view', kind: 'hosted-view',
    hosted: { url: 'https://viewer.example.ts.net/app/' } }] });
  await flush();
  const input = page.$('[data-pane=assistant] [data-next-message]');
  input.value = 'draft intact';
  const transcript = page.$('[data-pane=assistant] .thread-inner').firstElementChild;
  assert.ok(transcript);
  const back = () => {
    page.$('.hosted-head [aria-label="Close dashboard"]').click();
    assert.equal(page.$('.hosted-dashboard').hidden, true);
    assert.equal(page.window.document.querySelectorAll('iframe').length, 0);
    assert.equal(page.$('[data-pane=assistant]').hidden, false);
    assert.equal(page.$('[data-pane=assistant] [data-next-message]'), input);
    assert.equal(page.$('[data-pane=assistant] .thread-inner').firstElementChild, transcript);
    assert.equal(input.value, 'draft intact');
  };

  await choose(page, 'Hosted view');
  assert.equal(page.$('.hosted-body [data-modeler-state]').dataset.modelerState, 'unavailable');
  assert.match(page.$('.hosted-body').textContent, /require current identity mode/);
  assert.equal(page.$('.hosted-body iframe'), null);
  assert.ok(page.$('.hosted-body [data-modeler-open]') && page.$('.hosted-body [data-modeler-reload]'));
  back();

  page.server.authMode = 'identity';
  await choose(page, 'Hosted view');
  const frame = page.$('.hosted-body iframe');
  assert.equal(frame.getAttribute('src'), 'https://viewer.example.ts.net/app/');
  assert.equal(frame.getAttribute('referrerpolicy'), 'no-referrer');
  frame.dispatchEvent(new page.window.Event('load'));
  assert.equal(page.$('.hosted-body [data-modeler-state]').dataset.modelerState, 'loaded');
  back();
});

test('opening Atrium with a current roster needs no lane inventory', async t => {
  const page = openPage(t);
  await flush();
  page.openMenu();
  await flush();
  page.menu().find(row => row.textContent === 'Atrium').click();
  await flush();
  const { connected, lanes, sessions } = page.board.atrium();
  assert.equal(connected, true);
  assert.equal(lanes.length, 0);
  assert.equal(sessions[0].stream_id, 'fixture:assistant');
});

test('a lost connection keeps the Atrium rooms until the next lanes arrive', async t => {
  const page = openPage(t);
  await flush();
  page.openMenu();
  await flush();
  page.menu().find(row => row.textContent === 'Atrium').click();
  await flush();
  const sessions = [{ stream_id: 'fixture:assistant', visibility: 'default', session_kind: 'assistant_composite' }];
  const lane = { lane_id: 'wl-1', title: 'Lane', state: 'active', members: [], visible_chat: { available: 'none' } };
  const seen = async frame => {
    page.frames.forEach(fn => fn(frame));
    await flush();
    const { connected, lanes } = page.board.atrium();
    return [connected, lanes.length];
  };
  assert.deepEqual(await seen({ type: 'snapshot', connected: true, state_version: 2, sessions, work_lanes: { lanes: [lane] } }), [true, 1]);
  assert.deepEqual(await seen({ type: 'status', connected: false, state_version: 3 }), [false, 1]);
  assert.deepEqual(await seen({ type: 'snapshot', connected: true, state_version: 4, sessions }), [true, 1]);
});
