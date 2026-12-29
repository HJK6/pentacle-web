'use strict';

const crypto = require('node:crypto');
const readline = require('node:readline');
const { localBindingStore, browserKey, digest } = require('./local_thread_binding');

const TTL = 120_000;
const remoteMarkers = ['PENTACLE_STREAM_ID', 'AGENT_ORCH_STREAM_ID', 'AGENT_ORCH_INTERNAL_LEADER_STREAM_ID',
  'TMUX', 'TMUX_PANE', 'STY', 'SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION'];

function localTerminal({ stdin, stdout, env }) {
  return stdin?.isTTY === true && stdout?.isTTY === true && !stdin.destroyed
    && !remoteMarkers.some(key => Object.hasOwn(env, key));
}

function directLocalRequest(req) {
  const { localAddress, remoteAddress, localPort } = req.socket;
  if (localAddress !== '127.0.0.1' || remoteAddress !== '127.0.0.1' || !localPort
    || !/^\/cc(?:\?|$)/.test(req.url)) return false;
  const authority = '127.0.0.1:' + localPort;
  const headers = req.headersDistinct;
  return headers.host?.length === 1 && headers.host[0] === authority
    && headers.origin?.length === 1 && headers.origin[0] === 'http://' + authority
    && !Object.keys(headers).some(name => /^(?:forwarded$|via$|x-forwarded|x-real-ip$|tailscale-|x-original-|proxy-)/.test(name));
}

function signed(key, signature, origin, challenge) {
  if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  const bytes = Buffer.from(signature, 'base64url');
  const publicKey = browserKey(key);
  if (!publicKey || bytes.toString('base64url') !== signature) return false;
  const data = JSON.stringify(['pentacle-thread-pair-v1', origin, challenge, key]);
  return crypto.verify('sha256', Buffer.from(data), { key: publicKey, dsaEncoding: 'ieee-p1363' }, bytes);
}

function createLocalThreadPairing({ profilePath, appRoot, operator, authorized, terminal = process,
  now = () => performance.now() }) {
  const store = localBindingStore(profilePath, appRoot);
  if (!store) return null;
  const clients = new Map();
  let input;
  const log = outcome => terminal.stdout.write('[web] Threads ' + outcome + '\n');
  function invalidate(sender) { clients.delete(sender); }
  // The browser removes what it saved only for a pairing that ended, never because the daemon went away.
  function revoke(sender) {
    const client = clients.get(sender), ended = !!client?.scope?.publicKey && store.ended(client.scope.namespace);
    invalidate(sender);
    client?.disconnect(ended);
  }
  function state(sender) {
    const client = clients.get(sender);
    if (!client || !authorized(sender)) return null;
    const actor = operator();
    const binding = store.lookup(actor, client.origin);
    if (!binding) return null;
    return { client, actor, ...binding };
  }
  // Pin one namespace per authenticated socket. Only possession of the old
  // browser key selects the old drafts. Login alone always selects the same
  // independent default, whether or not a valid old record exists.
  function live(sender, issue = false) {
    const client = clients.get(sender);
    if (!client || (!client.scope && !issue)) return null;
    const value = state(sender);
    if (!client.scope && value) {
      client.pending = null;
      client.scope = { actor: value.actor, namespace: digest(['local-threads-v1', value.binding]) };
    }
    const scope = client.scope;
    if (!scope) return null;
    if (!value || scope.actor !== value.actor || (scope.publicKey &&
      (scope.publicKey !== value.record?.publicKey || scope.namespace !== value.record.namespace))) {
      revoke(sender);
      return null;
    }
    return scope;
  }
  function get(event) {
    const scope = live(event?.sender, true);
    if (!scope) return null;
    scope.issued = true;
    return { namespace: scope.namespace };
  }
  function issuedScope(event) {
    const scope = live(event?.sender);
    return scope?.issued ? { namespace: scope.namespace } : null;
  }
  function isCurrent(sender, namespace) {
    const scope = live(sender);
    return !!scope?.issued && scope.namespace === namespace;
  }
  function challenge({ sender }) {
    const value = state(sender);
    if (!value) return null;
    const challenge = crypto.randomBytes(32).toString('hex');
    value.client.pending = { challenge, expires: now() + TTL, actor: value.actor,
      binding: value.binding, namespace: value.record?.namespace };
    return { challenge, enroll: false };
  }
  function prove({ sender }, key, signature, enroll) {
    const client = clients.get(sender), pending = client?.pending;
    if (!pending) return null;
    client.pending = null;
    const value = state(sender);
    if (client.scope || !value?.record || pending.expires <= now() || pending.actor !== value.actor
      || pending.binding !== value.binding || pending.namespace !== value.record.namespace
      || enroll !== false || value.record.publicKey !== key || !signed(key, signature, client.origin, pending.challenge)) return null;
    client.scope = { actor: value.actor, namespace: value.record.namespace, publicKey: key };
    return { paired: true };
  }
  if (localTerminal(terminal)) {
    input = readline.createInterface({ input: terminal.stdin, terminal: false });
    input.on('line', line => {
      if (line !== 'unpair' || input.closed || !localTerminal(terminal)) return;
      const removed = store.remove();
      if (removed) for (const [sender, client] of clients) {
        client.pending = null;
        if (client.scope?.publicKey) revoke(sender);
      }
      log(removed ? 'old draft binding removed. Web login still grants access.' : 'no old draft binding removed.');
    });
  }
  // Also retire idle panels when the daemon disconnects or the binding changes.
  function revalidate() {
    for (const [sender, client] of clients) if (client.scope) live(sender);
  }
  const watch = setInterval(revalidate, 1000);
  watch.unref();
  function attach(sender, req, disconnect) {
    if (directLocalRequest(req)) clients.set(sender, { origin: req.headers.origin, disconnect });
  }
  function close() {
    clearInterval(watch);
    input?.close();
    clients.clear();
  }
  return { attach, get, issuedScope, isCurrent, invalidate, revalidate, challenge, prove, close };
}

function registerThreadPairHandlers(collector, pairing) {
  collector.handle('thread-pair:challenge', pairing?.challenge || (() => null));
  collector.handle('thread-pair:prove', pairing?.prove || (() => null));
}

module.exports = { createLocalThreadPairing, registerThreadPairHandlers };
