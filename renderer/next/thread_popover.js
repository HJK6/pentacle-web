'use strict';

const { loadingRing } = require('./chat_status');
const { createThreadShellBoundary } = require('./thread_shell_boundary');
const { mountThreadPanel } = require('./thread_panel');
const { createFilingFreshness } = require('./thread_filing');
const { createFixtureReadAdapter, createThreadReadCache, retryPause } = require('./thread_read_session');
const { discardThreadDrafts } = require('./thread_draft_queue');
const { discardPagePictures } = require('./draft_records');
const { forgetAccount } = require('./thread_indexed_store');

// Keep the first accepted namespace pinned for the shell lifetime. Selection,
// scope invalidation and DOM teardown belong only to the current opening.
function createThreadPopover(cc) {
  let namespace, filingScope, connectionGeneration, scopeTicket = 0, filings, cache, browseState = {};
  let unsubscribeCache;
  const reviewAttempts = new Map(), archives = new Map();
  const browseListeners = new Set();
  const publishBrowse = change => { for (const listener of browseListeners) listener(change); };
  function retireCache(kind = 'scope') {
    if (!cache) return;
    const previous = cache;
    unsubscribeCache?.(); unsubscribeCache = null; cache = null; filingScope = null; filings = null;
    previous.retire();
    publishBrowse({ kind });
  }
  function filingsFor({ scope, connectionGeneration: generation }) {
    if (namespace !== scope || connectionGeneration !== generation) throw new Error('Thread scope unavailable');
    const key = JSON.stringify([scope, generation]);
    if (key !== filingScope) {
      retireCache(); filingScope = key; filings = createFilingFreshness(); cache = createThreadReadCache();
      unsubscribeCache = cache.subscribe(publishBrowse);
    }
    return filings;
  }
  function cacheFor(initial) { filingsFor(initial); return cache; }
  async function readScope(current = () => true) {
    const ticket = ++scopeTicket;
    let scope;
    try { scope = await cc.threadScopeGet?.(); } catch (_) {}
    if (!current()) return null;
    const connection = cc.webConnectionState?.();
    // No answer on an open connection says nothing about the account. Open threads stay.
    if (scope === undefined && connection?.open !== false) return undefined;
    if (!scope || typeof scope.namespace !== 'string' || !/^[0-9a-f]{64}$/.test(scope.namespace) || typeof scope.connectionGeneration !== 'string'
      || !scope.connectionGeneration || (namespace && namespace !== scope.namespace)
      || (connection && (!connection.open || String(connection.epoch) !== scope.connectionGeneration))) {
      if (ticket === scopeTicket) retireCache(connection?.open === false ? 'reset' : 'scope');
      return null;
    }
    if (connectionGeneration && connectionGeneration !== scope.connectionGeneration) retireCache('reconnect');
    namespace = scope.namespace; connectionGeneration = scope.connectionGeneration;
    return scope;
  }
  function readList(initial, passive, ticket) {
    const owned = cache;
    if (!owned || JSON.stringify([initial.scope, initial.connectionGeneration]) !== filingScope
      || connectionGeneration !== initial.connectionGeneration) return Promise.resolve({ error: new Error('Thread scope unavailable'), ticket });
    if (owned.pendingList && passive) return owned.pendingList.result;
    // A passive read cannot obtain the opening grant of a foreground list.
    // Reuse the actual issue ticket so a response begun before a denial
    // cannot gain authority when a later passive reader joins the request.
    const pending = { result: Promise.resolve().then(() => cc.threadList(initial.scope, 'open_attention', ...(passive ? ['refresh'] : [])))
      .then(response => ({ response, ticket }), error => ({ error, ticket })) };
    owned.pendingList = pending;
    void pending.result.finally(() => { if (owned.pendingList === pending) owned.pendingList = null; }).catch(() => {});
    return pending.result;
  }
  function mount(popover, options) {
    const { env, onReady, onClose } = options;
    const doc = popover.ownerDocument;
    const root = doc.createElement('div');
    let disposed = false, control, mountCache, listChangedWhileOpening = false;
    let host = popover;
    const current = () => !disposed && root.parentNode === host;
    function listChanged() {
      if (!current() || !mountCache || mountCache !== cache) return;
      if (control) control.listChanged();
      else listChangedWhileOpening = true;
    }
    const handle = { destroy, listChanged, refreshReview: () => control?.refreshReview?.(), setNativePosition: (id, position) => control?.setNativePosition?.(id, position), moveTo(destination) {
      host = destination;
      host.replaceChildren(root);
    }, recording() { return control?.recording?.(); }, cancelRecording() { return control?.cancelRecording?.(); }, invalidateFiling(id) { control?.invalidateFiling(id); }, getNamespace: () => boundary.current().scope };
    const boundary = createThreadShellBoundary({ readScope: async () => {
      for (let failures = 1; ; failures++) {
        const scope = await readScope(current);
        if (scope !== undefined || !cc.threadScopeGet) return scope;
        if (current() && !root.childElementCount) root.append(loadingRing(doc, 'Loading threads…'));
        await new Promise(resolve => env.setTimeout(resolve, retryPause(failures)));
        if (!current()) return null;
      }
    } });
    function message(text) {
      const line = doc.createElement('p');
      line.className = 'threads-empty';
      line.setAttribute('role', 'status');
      line.textContent = text;
      return line;
    }
    async function copyMessage(event) {
      const button = event.target.closest('.slot-chat-copy-btn');
      if (!button || !current() || !root.contains(button)) return;
      let feedback = 'Copied';
      try { await env.navigator.clipboard.writeText(button.dataset.copyText || ''); }
      catch { feedback = 'Try again'; }
      if (!current() || !root.contains(button)) return;
      button.textContent = feedback;
      env.setTimeout(() => {
        if (current() && root.contains(button)) button.textContent = 'Copy';
      }, 1200);
    }
    function destroy() {
      if (disposed) return;
      control?.rememberPosition?.();
      disposed = true;
      root.removeEventListener('click', copyMessage);
      boundary.invalidate();
      control?.destroy();
      root.remove();
    }
    function unavailable() {
      if (!current()) return;
      destroy();
      if (options.onScopeLost) options.onScopeLost();
      else if (host === popover) {
        const line = message('Threads unavailable');
        popover.replaceChildren(line);
        void askAgain(line);
      } else onClose?.();
    }
    // The list comes by itself once the service answers again, as long as the line is on screen.
    async function askAgain(line) {
      while (options.onAvailable) {
        await new Promise(resolve => env.setTimeout(resolve, retryPause(1)));
        if (line.parentNode !== popover || popover.hidden) return;
        const list = await mount.readBrowse({ refresh: true }).catch(() => null);
        if (line.parentNode !== popover || popover.hidden) return;
        if (list) { options.onAvailable(); return; }
      }
    }
    // Reopen waits for the authenticated scope, but never displays a second
    // list-loading status for an already confirmed page in the same socket.
    const connection = cc.webConnectionState?.();
    const sameConnection = !connection || (connection.open && String(connection.epoch) === connectionGeneration);
    if (!cache?.list || !sameConnection) root.append(loadingRing(doc, 'Loading threads…'));
    root.addEventListener('click', copyMessage);
    popover.replaceChildren(root);
    void mountThreadPanel(root, { ...options, cc, boundary, filingsFor, reviewAttempts, archives,
      cacheFor: initial => { mountCache = cacheFor(initial); return mountCache; },
      ownsCache: () => current() && mountCache === cache, readList,
      browseStateFor: initial => { filingsFor(initial); return browseState; },
      onScopeLost: () => { if (current() && mountCache === cache) retireCache(); unavailable(); },
      onClose: () => { if (current()) onClose?.(); },
      onNavigate: (id, picker, browseChoice, pending) => { if (current()) options.onNavigate?.(handle, id, picker, browseChoice, pending); },
      onRevoke: id => { if (current()) options.onRevoke?.(handle, id); },
      onBinding: (id, chat, receipts) => { if (current()) options.onBinding?.(handle, id, chat, receipts); },
      onSummary: (id, model, actions) => { if (current()) options.onSummary?.(handle, id, model, actions); },
      onFiling: (id, hue) => current() ? options.onFiling?.(handle, id, hue) : 'neutral',
    }).then(panel => {
      if (!current()) { panel.destroy(); return; }
      control = panel;
      if (listChangedWhileOpening) control.listChanged();
      onReady?.();
    }).catch(unavailable);
    return handle;
  }
  // The assistant projects labels from exactly the same authorized browse population.
  // No opening or append capability is derived from a cached or passive read.
  mount.readBrowse = async ({ getInventory = () => ({}), refresh = false } = {}) => {
    const scope = await readScope();
    if (!scope) return null;
    const initial = { scope: scope.namespace, connectionGeneration: scope.connectionGeneration };
    let owned;
    try { owned = cacheFor(initial); } catch (_) { return null; }
    const isCurrent = () => {
      const connection = cc.webConnectionState?.();
      return owned === cache && namespace === initial.scope && connectionGeneration === initial.connectionGeneration
        && (!connection || (connection.open && String(connection.epoch) === initial.connectionGeneration));
    };
    const reader = createFixtureReadAdapter({ cache: owned, filings, getInventory, ownsCache: isCurrent,
      request() { throw new Error('Only list reads are available'); },
      async requestList(ticket) {
        const result = await readList(initial, true, ticket);
        if (!isCurrent()) throw new Error('Thread scope unavailable');
        return result;
      } });
    try {
      if (refresh || !reader.hasCachedList()) await reader.loadList({ passive: true, isCurrent });
      return isCurrent() && reader.hasCachedList() ? reader.snapshot().list : null;
    } finally { reader.destroy(); }
  };
  // The labels reader can discover an account change before another list
  // read. Retire the same cache that owns open panels and first drafts.
  mount.retireScope = () => retireCache();
  mount.subscribeBrowse = listener => { browseListeners.add(listener); return () => browseListeners.delete(listener); };
  mount.disconnect = (env, localNamespace, revoked) => {
    retireCache(revoked ? 'scope' : 'reset');
    if (!revoked) return;
    reviewAttempts.clear(); archives.clear();
    browseState = {};
    discardThreadDrafts(localNamespace);
    discardPagePictures(env, localNamespace);
    // The person signed out here: nothing they wrote stays in this browser.
    void forgetAccount({ indexedDB: env.indexedDB, namespace: localNamespace }).catch(error => console.warn('[web] saved drafts not removed:', error?.name));
  };
  return mount;
}

module.exports = { createThreadPopover };
