'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { profileIdentity, digest } = require('./local_thread_binding');
const SIDECAR = 'thread-storage-scope.v1.json';

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
}

function approvedPrivateProfile({ configuredPath, selectedPath, appRoot } = {}) {
  if (![configuredPath, selectedPath, appRoot].every(value => typeof value === 'string' && path.isAbsolute(value))
    || configuredPath !== selectedPath) return false;
  try {
    const profile = fs.realpathSync(configuredPath), root = fs.realpathSync(appRoot);
    if (profile !== configuredPath || root !== appRoot) return false;
    const release = path.dirname(root), releases = path.dirname(release);
    if (path.basename(root) !== 'app' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})-web$/.test(path.basename(release))
      || path.basename(releases) !== 'releases' || fs.realpathSync(releases) !== releases) return false;
    return !inside(root, profile) && !inside(releases, profile);
  } catch (_) { return false; }
}

// Read only: the release owner provisions and rotates the binding. No login or
// path is returned on failure. isPrivateProfile must reject release paths.
function readThreadScope({ profilePath, operatorLogin, allowLogins, isPrivateProfile, uid = process.getuid?.() } = {}) {
  if (typeof profilePath !== 'string' || !path.isAbsolute(profilePath) || typeof operatorLogin !== 'string'
    || !operatorLogin || !Array.isArray(allowLogins) || allowLogins.length !== 1 || allowLogins[0] !== operatorLogin
    || typeof isPrivateProfile !== 'function' || !Number.isInteger(uid)) return null;
  let fd;
  try {
    const profile = fs.realpathSync(profilePath);
    if (isPrivateProfile(profile) !== true) return null;
    const dir = fs.realpathSync(path.dirname(profile)), dirInfo = fs.lstatSync(dir);
    if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink() || dirInfo.uid !== uid || (dirInfo.mode & 0o7777) !== 0o700) return null;
    const file = path.join(dir, SIDECAR), before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== uid || (before.mode & 0o7777) !== 0o600 || before.size > 512) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || opened.uid !== uid || (opened.mode & 0o7777) !== 0o600 || opened.size > 512
      || before.dev !== opened.dev || before.ino !== opened.ino) return null;
    const bytes = Buffer.alloc(513), length = fs.readSync(fd, bytes, 0, bytes.length, 0);
    if (length > 512) return null;
    const content = bytes.subarray(0, length).toString('utf8');
    const after = fs.lstatSync(dir);
    if (!after.isDirectory() || after.isSymbolicLink() || after.uid !== uid || (after.mode & 0o7777) !== 0o700
      || after.dev !== dirInfo.dev || after.ino !== dirInfo.ino) return null;
    const keys = [...content.matchAll(/"(?:\\.|[^"\\])*"(?=\s*:)/g)].map(match => JSON.parse(match[0]));
    if (keys.length !== 3 || new Set(keys).size !== 3 || !['version', 'operator_login', 'namespace'].every(key => keys.includes(key))) return null;
    const value = JSON.parse(content);
    if (!value || Array.isArray(value) || typeof value !== 'object' || Object.keys(value).length !== 3
      || value.version !== 1 || value.operator_login !== operatorLogin || typeof value.namespace !== 'string'
      || !/^[0-9a-f]{64}$/.test(value.namespace)) return null;
    return value.namespace;
  } catch (_) { return null; }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} } }
}

// Pin the choice before accepting browsers. A missing record is meaningful
// only inside a verified private directory. Never switch storage mid-session.
function selectThreadStorage({ profilePath, configuredPath, appRoot, servedRoots = [],
  operatorLogin, allowLogins, origin, endpoint }) {
  const unavailable = { mode: 'unavailable', readScope: () => null };
  const identity = profileIdentity(profilePath, appRoot);
  if (!identity || configuredPath !== profilePath || !operatorLogin || !origin
    || !Array.isArray(allowLogins) || allowLogins.length !== 1 || allowLogins[0] !== operatorLogin) return unavailable;
  const releases = path.dirname(path.dirname(appRoot));
  const roots = path.basename(releases) === 'releases' ? [...servedRoots, releases] : servedRoots;
  const file = path.join(path.dirname(profilePath), SIDECAR);
  function recordPresent() {
    for (const root of roots) {
      if (root && inside(fs.realpathSync(root), profilePath)) throw new Error('Profile inside served data');
    }
    return !!fs.lstatSync(file, { throwIfNoEntry: false });
  }
  try {
    const managed = recordPresent();
    const approved = selectedPath => approvedPrivateProfile({ configuredPath, selectedPath, appRoot });
    if (managed && !approved(profilePath)) return { ...unavailable, mode: 'unavailable (record requires managed release)' };
    const readRecord = () => readThreadScope({ profilePath, operatorLogin, allowLogins, isPrivateProfile: approved });
    let namespace;
    if (managed) namespace = readRecord();
    else {
      if (typeof endpoint !== 'string' || !/^wss?:\/\/[^/\s]/.test(endpoint) || /[\s\\?#]/.test(endpoint)) return unavailable;
      const url = new URL(endpoint);
      if (url.username || url.password || endpoint.split('/')[2].includes('@')) return unavailable;
      namespace = digest(['web-threads-v1', profilePath, origin, operatorLogin, url.href]);
    }
    if (!namespace) return unavailable;
    function readScope() {
      if (!namespace) return null;
      try {
        if (profileIdentity(profilePath, appRoot) === identity && recordPresent() === managed
          && (!managed || readRecord() === namespace)) return namespace;
      } catch { /* Any filesystem error invalidates this selection. */ }
      namespace = null;
      return null;
    }
    return { mode: managed ? 'managed' : 'default', readScope };
  } catch { return unavailable; }
}

function createThreadScopeAuthority({ identityAuth, viewerForSender, isOperator, isAuthorizedSender, readScope } = {}) {
  const issued = new WeakMap();
  function allowed(sender) {
    return identityAuth === true && typeof viewerForSender === 'function'
      && typeof isOperator === 'function' && typeof isAuthorizedSender === 'function'
      && isAuthorizedSender(sender) === true && isOperator(viewerForSender(sender)) === true;
  }
  function get(event) {
    const sender = event?.sender;
    if (!allowed(sender) || typeof readScope !== 'function') return null;
    const namespace = readScope();
    if (!namespace || !allowed(sender)) return null;
    issued.set(sender, namespace);
    return { namespace };
  }
  function isCurrent(sender, namespace) {
    if (!allowed(sender) || typeof readScope !== 'function' || !namespace || issued.get(sender) !== namespace) return false;
    const value = readScope();
    if (!value || value !== namespace || !allowed(sender)) { issued.delete(sender); return false; }
    return true;
  }
  return { get, isCurrent, invalidate(sender) { if (sender) issued.delete(sender); } };
}
function createThreadScopeHandler(options) { return createThreadScopeAuthority(options).get; }
async function runScopedThreadOperation({ authority, sender, namespace, operation } = {}) {
  if (!authority?.isCurrent?.(sender, namespace) || typeof operation !== 'function') throw new Error('Thread scope unavailable');
  let result;
  try { result = await operation(); }
  catch (error) {
    if (!authority.isCurrent(sender, namespace)) throw new Error('Thread scope unavailable');
    throw error;
  }
  if (!authority.isCurrent(sender, namespace)) throw new Error('Thread scope unavailable');
  return result;
}
module.exports = { selectThreadStorage, approvedPrivateProfile, readThreadScope, createThreadScopeAuthority, createThreadScopeHandler, runScopedThreadOperation };
