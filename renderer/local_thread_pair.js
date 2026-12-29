'use strict';

const { openThreadIndexedStore } = require('./next/thread_indexed_store');

const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
const domain = 'pentacle-thread-pair-v1';

function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function localOrigin(env, socket) {
  if (env?.isSecureContext !== true || !env.location?.origin) return null;
  const { origin } = env.location;
  const url = new URL(origin);
  if (origin !== url.origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) return null;
  if (!env.crypto?.subtle || !env.indexedDB) return null;
  if (socket && socket.url !== 'ws://' + url.host + '/cc?lists=changes' && socket.url !== 'ws://' + url.host + '/cc') return null;
  return origin;
}

async function browserKey(env, origin) {
  const store = await openThreadIndexedStore({ indexedDB: env.indexedDB, name: domain });
  try {
    const pair = await store.transact(tx => tx.get(origin));
    const key = pair?.privateKey;
    if (key?.type !== 'private' || key.extractable !== false || key.algorithm.name !== algorithm.name
      || key.algorithm.namedCurve !== algorithm.namedCurve || !key.usages.includes('sign')
      || pair.publicKey?.type !== 'public' || pair.publicKey.algorithm.name !== algorithm.name
      || pair.publicKey.algorithm.namedCurve !== algorithm.namedCurve) return null;
    return pair;
  } finally { store.close(); }
}

function createLocalThreadPair(transport, env) {
  // A saved key can recover an existing draft store. Never create a new
  // key or change the selected store after a scope is issued on this socket.
  let pending;
  async function recover(epoch, origin) {
    const current = () => {
      const state = transport.connectionState;
      return state.open && state.epoch === epoch && localOrigin(env, transport.socket) === origin;
    };
    const pair = await browserKey(env, origin).catch(() => null);
    if (!current()) return false;
    if (!pair) return true;
    const reply = await transport.call('thread-pair:challenge');
    if (!current() || !reply || typeof reply !== 'object' || Array.isArray(reply) || Object.keys(reply).length !== 2
      || typeof reply.challenge !== 'string' || !/^[0-9a-f]{64}$/.test(reply.challenge)
      || reply.enroll !== false) return false;
    const publicKey = base64url(await env.crypto.subtle.exportKey('spki', pair.publicKey));
    if (!current()) return false;
    const bytes = new TextEncoder().encode(JSON.stringify([domain, origin, reply.challenge, publicKey]));
    const signature = await env.crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, bytes);
    if (signature.byteLength !== 64 || !current()) return false;
    await transport.call('thread-pair:prove', publicKey, base64url(signature), false);
    return current();
  }

  return function recoverLocalDrafts(epoch) {
    const origin = localOrigin(env, transport.socket);
    if (!origin) return false;
    if (!pending || pending.epoch !== epoch || pending.origin !== origin) {
      const attempt = { origin, epoch };
      pending = attempt;
      attempt.result = recover(epoch, origin).finally(() => { if (pending === attempt) pending = null; });
    }
    return pending.result;
  };
}

module.exports = { createLocalThreadPair };
