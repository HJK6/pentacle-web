'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Pin the old format independently of today's reader.
function legacyBinding(file, origin, actor, publicKey) {
  const hash = parts => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  const dir = path.dirname(file), folder = fs.statSync(dir);
  const profile = hash(['local-profile-v1', process.getuid(), file, folder.dev, folder.ino]);
  const binding = hash(['local-binding-v1', profile, actor.identity, origin]);
  const record = { version: 1, profile, binding, publicKey, namespace: 'b'.repeat(64) };
  fs.writeFileSync(path.join(dir, 'thread-local-browser.v1.json'), JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
  return record;
}

async function legacyKey(indexedDB, origin) {
  const { openThreadIndexedStore } = require('../../renderer/next/thread_indexed_store');
  const store = await openThreadIndexedStore({ indexedDB, name: 'pentacle-thread-pair-v1' });
  const pair = await crypto.webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  await store.transact(tx => tx.put(origin, pair));
  store.close();
  return Buffer.from(await crypto.webcrypto.subtle.exportKey('spki', pair.publicKey)).toString('base64url');
}

module.exports = { legacyBinding, legacyKey };
