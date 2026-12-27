#!/usr/bin/env node
'use strict';
// Read-only before and after checks; deployment proof is recorded by the caller.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

async function verifyAssets(fetchBytes, manifest, entryBytes, config) {
  const entry = 'next/index.html';
  if (!Object.keys(manifest).length || digest(entryBytes) !== manifest[entry]) return false;
  if (entryBytes.toString().split('<!--PENTACLE_CONFIG-->').length !== 2) return false;
  const substituted = Buffer.from(entryBytes.toString().replace(
    '<!--PENTACLE_CONFIG-->',
    () => `<script>window.__PENTACLE_CONFIG__=${JSON.stringify(config).replace(/</g, '\\u003c')};</script>`,
  ));
  for (const [name, expected] of Object.entries(manifest)) {
    if (!name || name.startsWith('/') || name.split('/').some(part => !/^[A-Za-z0-9._-]+$/.test(part) || part === '.' || part === '..')) return false;
    const bytes = await fetchBytes(name);
    if (!Buffer.isBuffer(bytes)) return false;
    if (digest(bytes) !== (name === entry ? digest(substituted) : expected)) return false;
  }
  return true;
}
function* dashboardSamples(root, allowlist, embeds = false) {
  try {
    const realRoot = fs.realpathSync(root);
    for (const version of fs.readdirSync(realRoot).sort()) {
      if (!/^[0-9A-Za-z.+-]{1,64}$/.test(version) || /^\.+$/.test(version)) continue;
      try {
        const directory = fs.realpathSync(path.join(realRoot, version));
        if (path.dirname(directory) !== realRoot) continue;
        const catalogPath = path.join(directory, 'catalog.json'), catalogInfo = fs.lstatSync(catalogPath);
        if (catalogInfo.isSymbolicLink() || !catalogInfo.isFile() || catalogInfo.size > 1024 * 1024) continue;
        const fd = fs.openSync(catalogPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        let raw;
        try {
          const opened = fs.fstatSync(fd);
          if (!opened.isFile() || opened.dev !== catalogInfo.dev || opened.ino !== catalogInfo.ino) continue;
          raw = fs.readFileSync(fd);
        } finally { fs.closeSync(fd); }
        const catalog = JSON.parse(raw.toString());
        const entries = allowlist(catalog, version);
        if (!(entries instanceof Map)) continue;
        if (embeds) validateCatalog(catalog);
        for (const [file, expected] of entries) {
          if (!/^web\/[a-z0-9][a-z0-9._-]{0,80}\.(js|css)$/.test(file) || !/^[a-f0-9]{64}$/.test(expected)) continue;
          try {
            const real = fs.realpathSync(path.join(directory, file));
            if (!real.startsWith(directory + path.sep)) continue;
            const data = fs.readFileSync(real);
            if (digest(data) !== expected) continue;
            if (!embeds) {
              yield { route: `/dashboards/private/${version}/${file}`, sha256: expected };
              continue;
            }
            for (const board of catalog.boards) {
              if (board.kind === 'web-adapter' && board.id !== 'design' && board.visible !== false
                  && !board.actions?.length && board.web.script === file && board.web.sha256 === expected) yield board.id;
            }
          } catch (_) { /* A missing candidate cannot prove content. */ }
        }
      } catch (_) { /* Ignore incomplete versions. */ }
    }
  } catch (_) { /* An unreadable root cannot prove content. */ }
}
function findDashboardSample(root, allowlist) {
  return dashboardSamples(root, allowlist).next().value ?? null;
}
async function dashboardEmbedBytes(root, request) {
  // The template itself is reserved. Only the live catalog can authorize its
  // rendered route, even when older catalog versions remain on disk.
  check((await request('/next/dashboard-embed.html')).status === 404, 'reserved dashboard entry');
  const tried = new Set();
  for (const id of dashboardSamples(root, catalogAllowlist, true)) {
    if (tried.has(id)) continue;
    tried.add(id);
    const response = await request('/next/embed/dashboard/' + id);
    if (response.status === 404) continue;
    check(response.status === 200, 'dashboard embed');
    return response.body;
  }
  throw new Error('dashboard embed unavailable');
}
function findDesignDigest(response) {
  try {
    if (response?.status !== 200 || !Buffer.isBuffer(response.body)) return null;
    const data = JSON.parse(response.body.toString());
    return Array.isArray(data.projects) && data.projects.length ? digest(response.body) : null;
  } catch (_) { return null; }
}
function identityHeaders(allowedLogin, status) {
  const net = require('node:net');
  if (typeof allowedLogin !== 'string' || !allowedLogin || !Array.isArray(status?.Self?.TailscaleIPs)) throw new Error('identity check unavailable');
  const address = status.Self.TailscaleIPs.find(value => net.isIPv4(value));
  if (!address) throw new Error('identity check unavailable');
  const deniedLogin = allowedLogin === 'probe@example.com' ? 'other@example.com' : 'probe@example.com';
  const common = { 'x-forwarded-proto': 'https', 'x-forwarded-for': address };
  return { allowed: { ...common, 'tailscale-user-login': allowedLogin }, denied: { ...common, 'tailscale-user-login': deniedLogin } };
}
async function checkUnauthorized(requestStatus, headers) {
  return await requestStatus(headers.allowed) === 200 && await requestStatus(headers.denied) === 401 &&
    await requestStatus({}) === 401 &&
    await requestStatus({ 'tailscale-user-login': headers.allowed['tailscale-user-login'] }) === 401;
}
function publicationOwned(config, status) {
  if (!status || typeof status.TCP !== 'object' || typeof status.Web !== 'object') throw new Error('publication unavailable');
  const port = String(config.https_port), origin = new URL(config.origin);
  const authority = origin.port ? origin.host : origin.host + ':443';
  const matches = Object.entries(status.Web).filter(([key]) => key === authority || key.endsWith(':' + port));
  const present = Object.hasOwn(status.TCP, port);
  if (!present) {
    if (matches.length) throw new Error('publication inconsistent');
    return false;
  }
  let bind = config.bind; if (bind.includes(':')) bind = `[${bind}]`;
  const target = `http://${bind}:${config.port}`;
  const entry = matches[0];
  if (JSON.stringify(status.TCP[port]) !== JSON.stringify({ HTTPS: true }) || matches.length !== 1 || entry[0] !== authority ||
      JSON.stringify(entry[1]) !== JSON.stringify({ Handlers: { '/': { Proxy: target } } })) throw new Error('publication ownership unavailable');
  return true;
}
function bridgeRange(bridge, release, expectedSha = null) {
  if (!bridge || typeof bridge.init !== 'function') return null;
  try {
    const metadata = JSON.parse(fs.readFileSync(path.join(release, 'renderer/dist/web/build-commit.json'), 'utf8'));
    const min = metadata.min_protocol_version, max = metadata.max_protocol_version;
    if (metadata.schema_version !== 1 || !/^[a-f0-9]{40}$/.test(metadata.build_commit || '') ||
        (expectedSha && metadata.build_commit !== expectedSha) || !Number.isInteger(min) || !Number.isInteger(max) ||
        min < 1 || min > max) return null;
    return { min, max };
  } catch (_) { return null; }
}

const { execFileSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');
const { WebSocket } = require('ws');
const { desktopStartup } = require('../server/desktop_config');
const { freezeWebDist, webHealthIdentity, localBuildEvidence } = require('../server/web_build_id');
const { createCcHandlers } = require('../main/cc_handlers');
const { catalogAllowlist } = require('../server/private_dashboards');
const { validateCatalog } = require('../renderer/dashboards/catalog_loader');

function check(value, phase) {
  if (!value) throw new Error(phase);
}

function command(executable, ...args) {
  return execFileSync(executable, args, { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
}

function get(origin, route, headers = {}) {
  const target = new URL(route, origin);
  check(target.origin === new URL(origin).origin, 'external route');
  const client = target.protocol === 'https:' ? require('node:https') : require('node:http');
  return new Promise((resolve, reject) => {
    const request = client.get(target, { headers, timeout: 10000 }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 64 * 1024 * 1024) response.destroy();
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks), location: response.headers.location }));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', reject);
  });
}

function exchange(url, origin, onFrame, wrongOrigin = false) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { origin, handshakeTimeout: 5000 });
    const timer = setTimeout(() => finish(null), 15000);
    function finish(result) {
      clearTimeout(timer);
      ws.terminate();
      if (result) resolve(result);
      else reject(new Error('socket probe failed'));
    }
    ws.on('error', () => finish(null));
    ws.on('close', () => finish(null));
    ws.on('unexpected-response', (_, response) => {
      response.resume();
      finish(wrongOrigin && response.statusCode === 403);
    });
    ws.on('open', () => {
      if (wrongOrigin) finish(null);
      else if (origin) ws.send(JSON.stringify({ id: 1, method: 'chat-stream:get-state', args: [] }));
    });
    ws.on('message', raw => {
      try { onFrame(JSON.parse(raw), ws, finish); } catch { finish(null); }
    });
  });
}

function daemonIdentity(welcome, health) {
  const min = Object.hasOwn(welcome, 'min_protocol_version') ? welcome.min_protocol_version : 2;
  const max = Object.hasOwn(welcome, 'max_protocol_version') ? welcome.max_protocol_version : 2;
  const version = Object.hasOwn(welcome, 'protocol_version') ? welcome.protocol_version : 2;
  check(welcome.type === 'welcome' && /^[a-f0-9]{40}$/.test(welcome.runtime_sha)
    && Object.hasOwn(welcome, 'min_protocol_version') === Object.hasOwn(welcome, 'max_protocol_version')
    && [min, max, version].every(Number.isInteger) && min > 0 && min <= version && version <= max
    && health.min_protocol_version <= max && health.max_protocol_version >= min, 'daemon welcome');
  return { runtime_sha: welcome.runtime_sha, min, max, version };
}

function history(config, runtime, sha) {
  const streamId = config.probe_stream;
  const url = new URL('/cc', config.origin);
  url.protocol = 'wss:';
  let transcript, count;
  return exchange(url, config.origin, (frame, ws, finish) => {
    if (frame.id === 1) {
      const state = frame.result;
      check(frame.ok && state?.connected === true && state.runtime_sha === runtime && state.build_sha === sha
        && state.sessions.some(row => row.stream_id === streamId), 'snapshot');
      ws.send(JSON.stringify({ id: 2, method: 'chat-stream:request-stream-events', args: [{ streamId, limit: 8 }] }));
    }
    const push = frame.event === 'chat-stream:frame' && frame.args[0];
    if (push?.type === 'stream_events' && push.stream_id === streamId && push.events?.length) {
      transcript = digest(JSON.stringify(push.events));
      count = push.events.length;
    }
    if (frame.id === 2) {
      check(frame.ok && frame.result?.ok && frame.result.stream_id === streamId && transcript
        && frame.result.received === count, 'history');
      finish(transcript);
    }
  });
}

async function checkRoutes(request) {
  for (const alias of ['/next', '/next/']) {
    const response = await request(alias + '?probe=1');
    check(response.status === 302 && response.location === '/?probe=1', 'redirect');
  }
  for (const route of ['/legacy', '/legacy/', '/web.html', '/fixture.html', '/bundle.js', '/asset-popout.html', '/next/forge-embed.html']) {
    check((await request(route)).status === 404, 'retired route');
  }
}

function checkBuild(health, expected, sha) {
  check(/^[a-f0-9]{40}$/.test(sha) && expected.release_sha === sha && health.ok === true &&
    /^[a-f0-9]{16}$/.test(expected.build_id) && Number.isInteger(expected.schema_version) &&
    Object.keys(expected).every(key => health[key] === expected[key]), 'build identity');
}

async function verifyRefusal(config, request = get) {
  check(config.bind === '127.0.0.1' && Number.isInteger(config.port), 'loopback');
  const denied = Buffer.from('{"error":"tailnet identity required"}');
  for (const route of ['/', '/api/health', '/next/bundle.js']) {
    const response = await request('http://127.0.0.1:' + config.port, route);
    check(response.status === 401 && denied.equals(response.body), 'anonymous refusal');
  }
}

async function runProbe(configPath, app, sha) {
  const { config, profile } = desktopStartup(['--config', configPath], {});
  check(config.identity === 'tailscale' && config.operator_login === config.allowed_login &&
    config.bind === '127.0.0.1' && path.isAbsolute(app), 'inputs');
  const request = route => get(config.origin, route);
  const json = async route => {
    const response = await request(route);
    check(response.status === 200, 'HTTP read');
    return JSON.parse(response.body);
  };
  const status = JSON.parse(command(config.tailscale, 'serve', 'status', '--json'));
  check(publicationOwned(config, status), 'proxy');
  const proxy = digest(JSON.stringify([config.origin, config.port, status.TCP[config.https_port]]));
  if (config.readback === 'local') {
    check(config.probe_stream === null && /^[a-f0-9]{40}$/.test(sha) &&
      app === path.join(config.release_root, sha + '-web', 'app') && fs.realpathSync(app) === app, 'release folder');
    const snapshot = freezeWebDist(path.join(app, 'renderer/dist/web'));
    const identity = webHealthIdentity(snapshot);
    check(identity.release_sha === sha && identity.build_id && Number.isInteger(identity.schema_version), 'local build');
    const hashes = localBuildEvidence(snapshot, app);
    await verifyRefusal(config);
    return { ok: true, readback: 'local', refused: true, release_sha: sha, build_id: identity.build_id, ...hashes, proxy };
  }
  check((config.readback === undefined || config.readback === 'signed') &&
    typeof config.probe_stream === 'string' && config.probe_stream, 'signed probe inputs');
  const headers = identityHeaders(config.allowed_login, JSON.parse(command(config.tailscale, 'status', '--json')));
  const local = 'http://' + config.bind + ':' + config.port;
  check(await checkUnauthorized(async values => (await get(local, '/api/health', values)).status, headers), 'viewer');
  const health = await json('/api/health');
  const frozen = freezeWebDist(path.join(app, 'renderer/dist/web'));
  const expected = webHealthIdentity(frozen);
  checkBuild(health, expected, sha);
  const direct = await get(local, '/api/health', headers.allowed);
  check(direct.status === 200, 'local health');
  checkBuild(JSON.parse(direct.body), expected, sha);
  await checkRoutes(request);
  const observed = await json('/api/config');
  if (fs.existsSync(path.join(app, 'server/desktop_config.js'))) {
    const projected = createCcHandlers({ CONFIG: profile, buildId: expected.build_id, hostedDashboardAuthMode: 'identity' }).publicConfig();
    check(isDeepStrictEqual(observed, JSON.parse(JSON.stringify(projected))), 'public config');
  }
  const manifest = Object.fromEntries([...frozen.files].map(([name, data]) => [name, digest(data)]));
  const routes = { 'next/index.html': '/', 'next/design-embed.html': '/next/embed/design' };
  let entry;
  check(['next/bundle.js', 'manifest.webmanifest', 'next/report.css', 'next/design-embed.html'].every(key => manifest[key]), 'manifest');
  check(await verifyAssets(async name => {
    if (name === 'next/dashboard-embed.html') return dashboardEmbedBytes(profile.dashboards.catalogRoot, request);
    const response = await request(routes[name] || '/' + name);
    if (name === 'next/index.html') entry = digest(response.body);
    return response.status === 200 ? response.body : null;
  }, manifest, frozen.files.get('next/index.html'), observed), 'static bytes');
  const sample = findDashboardSample(profile.dashboards.catalogRoot, catalogAllowlist);
  const board = sample && await request(sample.route);
  check(board?.status === 200 && digest(board.body) === sample.sha256, 'dashboard');
  const design = findDesignDigest(await request('/api/designs'));
  check(design, 'design');
  const url = new URL(profile.chatStream.url);
  check(url.hostname === '127.0.0.1' && url.port, 'local daemon');
  const pid = command(config.lsof, '-nP', '-iTCP:' + url.port, '-sTCP:LISTEN', '-t').trim();
  check(/^[1-9][0-9]*$/.test(pid), 'daemon listener');
  const welcome = await exchange(url, undefined, (frame, _, done) => done(frame));
  const identity = daemonIdentity(welcome, health);
  const daemon = digest(JSON.stringify([pid, url.href, identity]));
  const cc = new URL('/cc', config.origin);
  cc.protocol = 'wss:';
  await exchange(cc, 'https://denied.invalid', null, true);
  const transcript = await history(config, identity.runtime_sha, sha);
  check(await history(config, identity.runtime_sha, sha) === transcript, 'reconnect');
  return { ok: true, release_sha: sha, build_id: expected.build_id, runtime_sha: identity.runtime_sha, welcome: identity, daemon, proxy,
    transcript, entry, assets: digest(JSON.stringify(manifest)), bundle: manifest['next/bundle.js'], dashboard: sample.sha256, design };
}

module.exports = { verifyRefusal, verifyAssets, findDashboardSample, dashboardEmbedBytes, findDesignDigest, publicationOwned, bridgeRange,
  identityHeaders, checkUnauthorized, daemonIdentity, checkBuild, checkRoutes, runProbe };
if (require.main === module) {
  runProbe(...process.argv.slice(2)).then(result => console.log(JSON.stringify(result)), () => {
    console.log(JSON.stringify({ ok: false }));
    process.exitCode = 1;
  });
}
