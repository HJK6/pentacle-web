'use strict';

// Boots the current app (renderer/next/entry.js) in jsdom with its real chat
// store and transcript view. Only the host bridge and the terminal are fakes.
const { JSDOM } = require('jsdom');

// Bundled as the production build does, so the shared TypeScript loads on any Node.
const build = options => require('esbuild').buildSync({ bundle: true, platform: 'browser', write: false,
  logLevel: 'silent', ...options }).outputFiles[0].text;
const core = build({ entryPoints: [require.resolve('../../renderer/src/chat_core_entry.ts')], format: 'iife' });
const entry = build({ entryPoints: [require.resolve('../../renderer/next/entry')], format: 'cjs',
  external: ['../web_cc', '@xterm/*'] });

const flush = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };

const assistant = { stream_id: 'fixture:assistant', host: 'fixture', session_name: 'assistant',
  title: 'Assistant', visibility: 'visible', session_kind: 'assistant_composite', provider: 'composite' };
const chat = (name, extra = {}) => ({ stream_id: `fixture:${name}`, host: 'fixture', session_name: name,
  title: name, visibility: 'default', session_kind: 'session', provider: 'claude',
  session_generation: `generation-${name}`, ...extra });

function openApp(t, { sessions = [assistant, chat('a'), chat('b')], cc = {}, configure = () => {} } = {}) {
  const dom = new JSDOM('<main id="app"></main>', { url: 'https://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.innerWidth = 1440;
  window.Map = Map;
  window.structuredClone = structuredClone;
  window.fetch = async () => { throw new Error('no network in this shell'); };
  window.requestAnimationFrame = fn => setImmediate(fn);
  window.ResizeObserver = class { observe() {} disconnect() {} };
  class Term {
    cols = 72; rows = 24; unicode = {};
    loadAddon() {} attachCustomKeyEventHandler() {} onData() {} focus() {}
    write(data) { this.element.textContent += data; }
    open(mount) { this.element = window.document.createElement('i'); mount.append(this.element); }
    dispose() { this.element.remove(); }
  }
  class Addon { fit() {} onContextLoss() {} }
  const app = { window, calls: [], frame: () => {}, disconnect: () => {}, reconnect: () => {} };
  // Drive the real lazy loader once the test has opened a terminal.
  app.finishTerminalLoad = () => {
    window.PentacleTerminal = { Terminal: Term, FitAddon: Addon, Unicode11Addon: Addon, WebglAddon: Addon };
    for (const selector of ['script[src="' + window.TERMINAL_SCRIPT + '"]', 'link[href="' + window.TERMINAL_STYLE + '"]']) {
      app.$(selector).dispatchEvent(new window.Event('load'));
    }
  };
  const record = (name, result) => async (...args) => { app.calls.push([name, ...args]); return result; };
  window.cc = {
    getChatStreamState: async () => ({ connected: true, sessions, events: [] }),
    onChatStreamFrame(fn) { app.frame = fn; },
    onDisconnect(fn) { app.disconnect = fn; },
    onReconnect(fn) { app.reconnect = fn; },
    onPtyData() {}, exitCopyMode() {}, writePty() {}, resizePty() {},
    requestStreamEvents: async args => { app.calls.push(['history', args]); return { ok: true }; },
    promptList: async () => ({ ok: true, questions: [] }),
    createPty: record('create', 'pane'), killPty: record('kill'),
    chatRename: record('rename', { ok: true }), chatClose: record('close', { ok: true }),
    chatSpawnCatalog: async () => ({ ok: false }), getBuild: async () => null, reloadApp() {},
    ...cc,
  };
  window.eval(core);
  t.after(() => { window.PentacleChatStore.dispose(); window.close(); });
  configure(window);
  window.Function('require', entry)(id => id === '../web_cc' ? { installWebCc() {} }
    : { Terminal: Term, FitAddon: Addon, Unicode11Addon: Addon, WebglAddon: Addon });

  app.$ = css => window.document.querySelector(css);
  app.$$ = css => [...window.document.querySelectorAll(css)];
  app.store = window.PentacleChatStore;
  app.sessions = sessions;
  let asked = 0;
  // Opens a chat the way a question card's heading does.
  app.open = streamId => {
    const id = `open-${++asked}`;
    const question = { question_id: id, title: 'Fixture question', body: 'Pick one.', producer_stream_id: streamId,
      spec_id: null, state: 'open', response_mode: 'single_choice', options: [{ label: 'Yes', value: 'yes' }] };
    const notification = { notification_id: `${id}-notice`, producer: 'agent_question.v1', title: question.title,
      state: 'open', answer_to_stream_id: streamId, question };
    app.frame({ type: 'notification', notification });
    app.$('.questions-face .nq-back')?.click();
    app.$(`[data-testid="next-question-row-${id}"]`).click();
    app.$(`[data-testid="next-question-heading-${id}"]`).click();
    app.frame({ type: 'notification', notification: { ...notification, state: 'closed', question: { ...question, state: 'closed' } } });
  };
  // Stream ids of the chat cards on screen.
  app.cards = () => app.$$('.chat-card:not([hidden]) .thread-inner').map(node => node.dataset.streamId);
  return app;
}

module.exports = { openApp, assistant, chat, flush, settle };
