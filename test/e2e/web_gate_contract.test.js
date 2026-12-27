'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { bind, daemonPath, pin } = require('./lib/daemon_checkout');

const { home, visit, openChat, closeChat } = require('./lib/real_page');
const { seed: seedSendRecovery } = require('./lib/send_recovery');
const { parseArgs } = require('./web_gate');
const { freshPage } = require('./lib/real_page_context');

// A page whose expressions really run; waitFor looks once, so a wait the page
// does not satisfy fails at once.
function fakeSession({ connected = true, replaces = true, seatOpened = 'chat', showing } = {}) {
  const panes = Object.fromEntries(['chat', 'chat2'].map(seat =>
    [seat, { hidden: true, thread: { dataset: {} } }]));
  if (showing) Object.assign(panes.chat, { hidden: false, thread: { dataset: { streamId: showing } } });
  const newDocument = href => vm.createContext({
    location: { href },
    document: {
      querySelector(selector) {
        if (selector === '.next-app') return {};
        const match = selector.match(/^\[data-pane=(\w+)\]( \.thread-inner)?$/);
        return match ? (match[2] ? panes[match[1]].thread : panes[match[1]]) : null;
      },
    },
    window: {
      cc: { getChatStreamState: async () => ({ connected }) },
      PentacleChatStore: { getState: () => ({ sessions: [{ stream_id: 'local:one' }] }) },
      __fixtureOpenLinkedChat(streamId) {
        panes[seatOpened].hidden = false;
        panes[seatOpened].thread.dataset.streamId = streamId;
        return true;
      },
    },
  });
  let page = newDocument('http://127.0.0.1:1/other');
  const session = {
    visited: [],
    eval: async expression => vm.runInContext(expression, page),
    async send(method, params) {
      if (method !== 'Page.navigate') return;
      session.visited.push(params.url);
      if (replaces) page = newDocument(params.url);
    },
    async waitFor(expression, { label } = {}) {
      const value = await vm.runInContext(expression, page);
      if (!value) throw new Error('not reached: ' + label);
      return value;
    },
    async click(selector) {
      panes[selector.match(/data-pane=(\w+)/)[1]].hidden = true;
      return true;
    },
  };
  return session;
}

const context = options => ({ session: fakeSession(options), url: 'http://127.0.0.1:1/other', timeoutMs: 10 });

test('the current app is the root of the host, whatever page the gate started on', () => {
  assert.equal(home({ url: 'http://127.0.0.1:1/other' }), 'http://127.0.0.1:1/');
  assert.equal(home({ url: 'https://127.0.0.1:2/' }), 'https://127.0.0.1:2/');
});

test('a visit needs a new, connected document at the root', async () => {
  const ctx = context();
  await visit(ctx);
  assert.deepEqual(ctx.session.visited, ['http://127.0.0.1:1/']);
  await assert.rejects(visit(context({ replaces: false })), /not reached/);
  await assert.rejects(visit(context({ connected: false })), /not reached/);
});

test('opening a chat is done only when it shows in the named card, and closing hides it', async () => {
  const ctx = context();
  await openChat(ctx, 'local:one');
  await closeChat(ctx);
  assert.equal((await ctx.session.eval("document.querySelector('[data-pane=chat]').hidden")), true);
  await assert.rejects(openChat(context({ seatOpened: 'chat2' }), 'local:one'), /open in chat$/);
  await openChat(context({ seatOpened: 'chat2' }), 'local:one', 'chat2');
  await assert.rejects(openChat(context({ seatOpened: 'chat2', showing: 'local:other' }), 'local:one'), /open in chat$/);
  await assert.rejects(openChat(context(), 'local:absent'), /not reached/);
});

test('only a single installed-client seam may specify the exact candidate commit', () => {
  const seam = ['--scenario', 'installed-client-seam'];
  const commit = 'a'.repeat(40);
  const candidate = ['--candidate-commit', commit];
  assert.equal(parseArgs([]).candidateCommit, undefined);
  assert.equal(parseArgs(seam).candidateCommit, undefined);
  assert.equal(parseArgs([...candidate, ...seam]).candidateCommit, commit);
  assert.throws(() => parseArgs(candidate), /requires only/);
  assert.throws(() => parseArgs([...seam, ...candidate, '--scenario', 'branding']), /requires only/);
  assert.throws(() => parseArgs([...seam, ...candidate, '--scenario', 'own-assistant-current-app']), /requires only/);
  assert.throws(() => parseArgs([...seam, ...candidate, ...candidate]), /one full/);
  assert.throws(() => parseArgs([...seam, '--candidate-commit', 'HEAD']), /one full/);
});

test('explicit candidate verification keeps the CI pin and rejects drift', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'web-candidate-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Pentacle Agent');
  git('config', 'user.email', 'agent@users.noreply.github.com');
  git('commit', '-qm', 'Test candidate', '--allow-empty');
  const commit = git('rev-parse', 'HEAD');
  const pinned = pin.commit;
  assert.throws(() => bind(root), /clean daemon checkout/);
  bind(root, commit);
  assert.equal(daemonPath(), root);
  assert.equal(pin.commit, pinned);
  assert.throws(() => bind(root, 'b'.repeat(40)), /clean daemon checkout/);
  assert.throws(() => daemonPath(), /No verified daemon checkout/);
  fs.mkdirSync(path.join(root, 'test/e2e/lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'test/e2e/lib/seed_web_gate.py'), 'changed');
  assert.throws(() => bind(root, commit), /clean daemon checkout/);
});

test('the closing journey has the same command sender as the chat tools', () => {
  assert.equal(typeof require('./lib/next_chat_tools_scenarios').command, 'function');
});

test('the send counterpart refuses to start on a shared tmux server', async t => {
  const saved = { ...process.env };
  t.after(() => {
    for (const key of ['PATH', 'TMUX', 'TMUX_TMPDIR', 'PENTACLE_RUNTIME_DIR']) {
      if (key in saved) process.env[key] = saved[key]; else delete process.env[key];
    }
  });
  process.env.PATH = '';
  delete process.env.TMUX;
  process.env.PENTACLE_RUNTIME_DIR = '/nonexistent/own-run';
  delete process.env.TMUX_TMPDIR;
  await assert.rejects(seedSendRecovery('python3', '/nonexistent/scratch'), /private tmux server/);
  process.env.TMUX_TMPDIR = '/nonexistent/shared';
  await assert.rejects(seedSendRecovery('python3', '/nonexistent/scratch'), /private tmux server/);
});

// A browser counterpart that records what each CDP connection is asked to do.
function fakeBrowser({ listed = true } = {}) {
  const calls = [];
  class Socket {
    constructor(url) { this.url = url; }
    once(event, done) { if (event === 'open') queueMicrotask(done); }
  }
  class CdpSession {
    constructor(socket) { this.url = socket.url; }
    async send(method, params) {
      calls.push([this.url, method, params]);
      return method === 'Target.createBrowserContext' ? { browserContextId: 'context-1' } : { targetId: 'page-2' };
    }
    async enable() { calls.push([this.url, 'enable']); }
    close() { calls.push([this.url, 'close']); }
  }
  const cdp = { CdpSession, listTargets: async () => [{ id: 'page-1', webSocketDebuggerUrl: 'ws://page-1' },
    ...(listed ? [{ id: 'page-2', webSocketDebuggerUrl: 'ws://page-2' }] : [])] };
  const options = { cdp, port: 1, Socket, fetchJson: async () => ({ webSocketDebuggerUrl: 'ws://browser' }) };
  const trail = () => calls.map(([url, method]) => url.slice(5) + ' ' + method);
  return { calls, options, trail };
}

test('a fresh page is the new target in its own context, and closing disposes the context', async () => {
  const browser = fakeBrowser();
  const page = await freshPage({ ...browser.options, initScript: 'window.seeded = true' });
  assert.equal(page.browserContextId, 'context-1');
  assert.equal(browser.calls[1][2].browserContextId, 'context-1');
  assert.deepEqual(browser.trail().slice(2), ['page-2 enable', 'page-2 Page.addScriptToEvaluateOnNewDocument']);
  await page.close();
  assert.deepEqual(browser.trail().slice(4), ['page-2 close', 'browser Target.disposeBrowserContext', 'browser close']);
});

test('a page that cannot be attached leaves no context behind', async () => {
  const browser = fakeBrowser({ listed: false });
  await assert.rejects(freshPage(browser.options), /not listed/);
  assert.deepEqual(browser.trail().slice(2), ['browser Target.disposeBrowserContext', 'browser close']);
});
