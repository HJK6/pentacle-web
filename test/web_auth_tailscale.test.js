'use strict';

// Public network prefixes; computed examples are checked against fleet device addresses.
const RFC6598_PREFIX = '100.64.0.0/10';
const TAILNET_IPV6_PREFIX = 'fd7a:115c:a1e0::/48';
function rfc6598(offset) {
  const octets = RFC6598_PREFIX.split('/')[0].split('.').map(Number);
  const base = octets.reduce((value, part) => value * 256 + part, 0);
  const number = base + offset;
  return [24, 16, 8, 0].map(shift => Math.floor(number / (2 ** shift)) % 256).join('.');
}
function tailnet6(offset) {
  const prefix = TAILNET_IPV6_PREFIX.split(':').slice(0, 3).reduce((value, part) => (value << 16n) + BigInt('0x' + part), 0n);
  const number = (prefix << 80n) + offset;
  return Array.from({ length: 8 }, (_, i) => ((number >> BigInt((7 - i) * 16)) & 65535n).toString(16)).join(':');
}


// ── Web-host Tailscale identity auth (`--auth tailscale`) ────────────────────
// Behind `tailscale serve` the host binds loopback and trusts the proxy's
// identity headers instead of a token. Every case starts from a complete valid
// fixture (loopback peer, allow-listed login, forwarded https, one tailnet
// X-Forwarded-For, canonical Origin on the websocket) and varies exactly one
// field, for HTTP and for the /cc upgrade separately.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const WebSocket = require('ws');

const { main, parseArgs, createTailscaleAuth, isTailnetAddress } = require('../server/index.js');
const { micStartSameOrigin } = require('../server/mic_starter');

const LOGIN = 'operator@example.test';
const ORIGIN = 'https://pentacle-host.example-tailnet.ts.net';
const HOST = 'pentacle-host.example-tailnet.ts.net';

const VALID_V4 = {
  'tailscale-user-login': LOGIN,
  'x-forwarded-proto': 'https',
  'x-forwarded-for': `${rfc6598(12345)}`,
};
const VALID_V6 = { ...VALID_V4, 'x-forwarded-for': `${tailnet6(4660n)}` };

// One field varied per case. `undefined` removes the header; an array sends it
// as repeated header lines.
const IDENTITY_CASES = [
  ['Funnel', { 'Tailscale-Funnel-Request': 'true' }],
  ['empty Funnel', { 'tailscale-funnel-request': '' }],
  ['duplicate Funnel', { 'tailscale-funnel-request': ['false', 'false'] }],
  ['login missing', { 'tailscale-user-login': undefined }],
  ['login other', { 'tailscale-user-login': 'someone-else@example.test' }],
  ['login case variant', { 'tailscale-user-login': 'Operator@Example.test' }],
  ['login duplicated', { 'tailscale-user-login': [LOGIN, LOGIN] }],
  ['proto http', { 'x-forwarded-proto': 'http' }],
  ['proto missing', { 'x-forwarded-proto': undefined }],
  ['xff missing', { 'x-forwarded-for': undefined }],
  ['xff non-tailnet', { 'x-forwarded-for': '192.0.2.1' }],
  ['xff list of two', { 'x-forwarded-for': `${rfc6598(12345)}, ${rfc6598(12346)}` }],
  ['xff duplicate header', { 'x-forwarded-for': [`${rfc6598(12345)}`, `${rfc6598(12345)}`] }],
];

function vary(base, change) {
  const out = { ...base };
  for (const [k, v] of Object.entries(change)) {
    if (v === undefined) delete out[k]; else out[k] = v;
  }
  return out;
}

function scratch() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pentacle-web-ts-auth-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const profile = path.join(dir, 'profile.js');
  fs.writeFileSync(profile, "module.exports={appName:'PentacleTsAuthTest',chatStream:{localHost:'fixture',hosts:['local']},features:{mic:false}};\n", { mode: 0o600 });
  return { dir, home, profile };
}

async function startHost(t, extra = [], endpoint) {
  const { dir, home, profile } = scratch();
  if (endpoint) {
    t.mock.method(require('../main/chat_stream_client'), 'init', () => {});
    fs.appendFileSync(profile, 'module.exports.chatStream.url = ' + JSON.stringify(endpoint) + ';');
  }
  const realHome = process.env.HOME;
  process.env.HOME = home;
  const host = await main(['--profile', profile, '--port', '0', ...extra]);
  t.after(async () => {
    try { await host.close(); } catch {}
    if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return host;
}

const TS_ARGS = ['--bind', '127.0.0.1', '--auth', 'tailscale', '--allow-login', LOGIN, '--origin', ORIGIN];

function get(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

// Resolves { outcome: 'open', ws } or { outcome: 'rejected', status }.
function tryWs(port, headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/cc`, { headers });
    ws.once('open', () => resolve({ outcome: 'open', ws }));
    ws.once('unexpected-response', (_req, res) => { try { ws.terminate(); } catch {} resolve({ outcome: 'rejected', status: res.statusCode }); });
    ws.once('error', () => resolve({ outcome: 'rejected', status: null }));
  });
}

function request(ws, method, args = []) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture response timeout')), 2000);
    ws.once('message', (raw) => { clearTimeout(timer); resolve(JSON.parse(raw)); });
    ws.send(JSON.stringify({ id: 1, method, args }));
  });
}

function fakeReq(remoteAddress, headers) {
  const rawHeaders = [];
  for (const [k, v] of Object.entries(headers)) for (const one of [].concat(v)) rawHeaders.push(k, one);
  const flat = {};
  for (const [k, v] of Object.entries(headers)) flat[k] = Array.isArray(v) ? v.join(', ') : v;
  return { socket: { remoteAddress }, headers: flat, rawHeaders };
}

// ── flags and startup refusals ──────────────────────────────────────────────

test('--auth tailscale parses repeatable and comma-separated --allow-login and --origin', () => {
  const a = parseArgs(['--auth', 'tailscale', '--allow-login', 'a@x.test,b@x.test', '--allow-login', 'c@x.test', '--origin', ORIGIN]);
  assert.equal(a.auth, 'tailscale');
  assert.deepEqual(a.allowLogins, ['a@x.test', 'b@x.test', 'c@x.test']);
  assert.equal(a.origin, ORIGIN);
  assert.equal(parseArgs([]).auth, 'token', 'token mode stays the default');
  assert.throws(() => parseArgs(['--auth', 'magic']), /--auth/);
});

test('--auth tailscale startup refusals: routable bind, missing --origin, missing --allow-login, token file, bad origin', async (t) => {
  const { dir, home, profile } = scratch();
  const realHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome; fs.rmSync(dir, { recursive: true, force: true }); });
  const base = ['--profile', profile, '--port', '0', '--auth', 'tailscale'];
  await assert.rejects(main([...base, '--bind', `${rfc6598(12347)}`, '--allow-login', LOGIN, '--origin', ORIGIN]), /loopback/);
  await assert.rejects(main([...base, '--bind', '0.0.0.0', '--allow-login', LOGIN, '--origin', ORIGIN]), /loopback/);
  await assert.rejects(main([...base, '--bind', '127.0.0.1', '--allow-login', LOGIN]), /--origin/);
  await assert.rejects(main([...base, '--bind', '127.0.0.1', '--origin', ORIGIN]), /--allow-login/);
  const token = path.join(dir, 'web.token');
  fs.writeFileSync(token, 'x\n');
  await assert.rejects(main([...base, '--bind', '127.0.0.1', '--allow-login', LOGIN, '--origin', ORIGIN, '--token-file', token]), /--token-file/);
  for (const bad of ['http://pentacle-host.example-tailnet.ts.net', `${ORIGIN}/app`, 'not a url']) {
    await assert.rejects(main([...base, '--bind', '127.0.0.1', '--allow-login', LOGIN, '--origin', bad]), /--origin/);
  }
  // Tailscale-only flags are refused in token mode rather than silently ignored.
  await assert.rejects(main(['--profile', profile, '--port', '0', '--allow-login', LOGIN]), /--auth tailscale/);
});

// ── identity predicate (unit) ───────────────────────────────────────────────

test('isTailnetAddress accepts Tailscale CGNAT and IPv6 ranges only', () => {
  for (const ip of [rfc6598(0), rfc6598(4194303), tailnet6(0n), tailnet6((1n << 80n) - 1n), `${rfc6598(12348)}`, `${rfc6598(12345)}`, `${rfc6598(12349)}`, `${tailnet6(4661n)}`, `${tailnet6(4662n)}`]) {
    assert.equal(isTailnetAddress(ip), true);
  }
  for (const ip of [rfc6598(-1), rfc6598(4194304), tailnet6(-1n), tailnet6(1n << 80n), `${rfc6598(-1)}`, rfc6598(4194304), '192.0.2.1', '127.0.0.1', '::1', `${tailnet6(1208925819614629174706176n)}`, '', 'nonsense', `${rfc6598(12345)}, ${rfc6598(12346)}`]) {
    assert.equal(isTailnetAddress(ip), false);
  }
});

test('identity predicate: full valid fixtures pass; each single-field variation fails; non-loopback peer fails', () => {
  const auth = createTailscaleAuth({ allowLogins: [LOGIN], origin: ORIGIN });
  for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.equal(auth.isAuthed(fakeReq(peer, VALID_V4)), true, `v4 fixture via ${peer}`);
    assert.equal(auth.isAuthed(fakeReq(peer, VALID_V6)), true, `v6 fixture via ${peer}`);
  }
  for (const [name, change] of IDENTITY_CASES) {
    assert.equal(auth.isAuthed(fakeReq('127.0.0.1', vary(VALID_V4, change))), false, name);
  }
  for (const peer of [`${rfc6598(12345)}`, '192.0.2.1', undefined]) {
    assert.equal(auth.isAuthed(fakeReq(peer, VALID_V4)), false, `non-loopback peer ${peer}`);
  }
});

// ── real host: HTTP ─────────────────────────────────────────────────────────

test('HTTP: valid identity is served cookie-free; each single-field variation is 401 JSON; /login is 404', async (t) => {
  const host = await startHost(t, TS_ARGS);
  for (const valid of [VALID_V4, VALID_V6]) {
    const ok = await get(host.port, '/api/config', valid);
    assert.equal(ok.status, 200, 'control: full valid header set is served');
    assert.equal(JSON.parse(ok.body).appName, 'PentacleTsAuthTest');
    assert.equal(ok.headers['set-cookie'], undefined, 'no cookie is ever set');
    const page = await get(host.port, '/', valid);
    assert.equal(page.status, 200, 'authenticated root serves the app');
    assert.equal(page.headers['content-security-policy'], "frame-ancestors 'self'");
    assert.match(page.body, /window\.__PENTACLE_CONFIG__/);
    for (const alias of ['/next', '/next/']) {
      const redirect = await get(host.port, alias + '?probe=1&name=a%2Bb', valid);
      assert.equal(redirect.status, 302);
      assert.equal(redirect.headers.location, '/?probe=1&name=a%2Bb');
    }
    for (const retired of ['/legacy', '/legacy/', '/web.html', '/fixture.html', '/bundle.js', '/asset-popout.html']) {
      assert.equal((await get(host.port, retired, valid)).status, 404, retired);
    }
  }
  for (const [name, change] of IDENTITY_CASES) {
    for (const p of ['/api/config', '/', '/next/index.html']) {
      const r = await get(host.port, p, vary(VALID_V4, change));
      assert.equal(r.status, 401, `${name} ${p}`);
      assert.deepEqual(JSON.parse(r.body), { error: 'tailnet identity required' }, `${name} ${p} body`);
    }
  }
  const stale = await get(host.port, '/', { cookie: 'pentacle_web=0123456789abcdef' });
  assert.equal(stale.status, 401, 'a stale token cookie without identity headers is refused');
  assert.equal((await get(host.port, '/login', VALID_V4)).status, 404, '/login does not exist in this mode');
  const loginNoId = await get(host.port, '/login');
  assert.notEqual(loginNoId.status, 200, '/login never serves a form');
});

// ── real host: websocket upgrade ────────────────────────────────────────────

test('WS: valid identity + canonical Origin opens; identity variations 401; Origin variations 403', async (t) => {
  const host = await startHost(t, TS_ARGS);
  for (const valid of [VALID_V4, VALID_V6]) {
    const ok = await tryWs(host.port, { ...valid, Origin: ORIGIN });
    assert.equal(ok.outcome, 'open', 'control: full valid set with canonical Origin opens');
    ok.ws.close();
  }
  for (const [name, change] of IDENTITY_CASES) {
    const r = await tryWs(host.port, { ...vary(VALID_V4, change), Origin: ORIGIN });
    assert.deepEqual(r, { outcome: 'rejected', status: 401 }, name);
  }
  for (const [name, origin] of [['missing', undefined], ['null', 'null'], ['hostile', 'https://evil.example'], ['http scheme', `http://${HOST}`]]) {
    const headers = { ...VALID_V4 };
    if (origin !== undefined) headers.Origin = origin;
    const r = await tryWs(host.port, headers);
    assert.deepEqual(r, { outcome: 'rejected', status: 403 }, `origin ${name}`);
  }
  const stale = await tryWs(host.port, { Cookie: 'pentacle_web=0123456789abcdef', Origin: ORIGIN });
  assert.deepEqual(stale, { outcome: 'rejected', status: 401 }, 'stale cookie without identity headers');
});

// ── forwarded proto: same-origin admission through the proxy ────────────────

test('micStartSameOrigin honors X-Forwarded-Proto from a loopback peer only', () => {
  const req = (peer, headers) => ({ socket: { remoteAddress: peer }, headers: { host: HOST, origin: ORIGIN, ...headers } });
  assert.equal(micStartSameOrigin(req('127.0.0.1', { 'x-forwarded-proto': 'https' })), true, 'loopback proxy with https');
  assert.equal(micStartSameOrigin(req('::ffff:127.0.0.1', { 'x-forwarded-proto': 'https' })), true);
  assert.equal(micStartSameOrigin(req('127.0.0.1', {})), false, 'no forwarded proto: plain http expected');
  assert.equal(micStartSameOrigin(req(`${rfc6598(12345)}`, { 'x-forwarded-proto': 'https' })), false, 'forwarded proto from a non-loopback peer is ignored');
  assert.equal(micStartSameOrigin(req('127.0.0.1', { 'x-forwarded-proto': 'https', origin: 'https://evil.example' })), false, 'hostile Origin');
  assert.equal(micStartSameOrigin(req('127.0.0.1', { 'x-forwarded-proto': 'https, http' })), false, 'a forwarded-proto list is not trusted');
});

for (const mode of ['tailscale', 'token']) test(`mic:start-server and mic:request reach their handlers through the proxy (${mode} mode)`, async (t) => {
  let extra = TS_ARGS;
  let cookie = null;
  if (mode === 'token') {
    const tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pentacle-web-ts-token-'));
    t.after(() => fs.rmSync(tokenDir, { recursive: true, force: true }));
    const token = path.join(tokenDir, 'web.token');
    fs.writeFileSync(token, 'FIXTURE_WEB_TOKEN\n', { mode: 0o600 });
    extra = ['--bind', '127.0.0.1', '--token-file', token];
  }
  const host = await startHost(t, extra);
  if (mode === 'token') {
    const r = await fetch(`http://127.0.0.1:${host.port}/login`, { method: 'POST', body: 'token=FIXTURE_WEB_TOKEN', headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    cookie = r.headers.get('set-cookie').split(';')[0];
  }
  const invoked = [];
  const methods = ['mic:start-server', 'mic:request'];
  for (const m of methods) host.handlers[m].handler = () => { invoked.push(m); return { fixture: m }; };
  // Exactly what tailscale serve sends: Host preserved, forwarded https.
  const proxied = { ...VALID_V4, Host: HOST, 'x-forwarded-host': HOST, ...(cookie ? { Cookie: cookie } : {}) };
  const ok = await tryWs(host.port, { ...proxied, Origin: ORIGIN });
  assert.equal(ok.outcome, 'open');
  for (const m of methods) {
    const reply = await request(ok.ws, m);
    assert.deepEqual(reply, { id: 1, ok: true, result: { fixture: m } }, `${m} handler invoked and its result returned`);
  }
  ok.ws.close();
  assert.deepEqual(invoked, methods);
  const hostile = await tryWs(host.port, { ...proxied, Origin: 'https://evil.example' });
  assert.deepEqual(hostile, { outcome: 'rejected', status: 403 }, 'hostile Origin refused at the upgrade');
  assert.deepEqual(invoked, methods, 'no handler ran for the hostile Origin');
});

for (const operator of [true, false]) {
  test('Tailscale Threads require the explicit operator, operator configured = ' + operator, async t => {
    const args = operator ? [...TS_ARGS, '--operator-login', LOGIN] : TS_ARGS;
    const host = await startHost(t, args, 'ws://127.0.0.1:1');
    const connect = headers => tryWs(host.port, { ...VALID_V4, Origin: ORIGIN, ...headers });
    const first = await connect({});
    assert.equal(first.outcome, 'open');
    t.after(() => first.ws.terminate());
    const reply = await request(first.ws, 'thread-scope:get');
    assert.equal(reply.ok, true);
    if (!operator) return assert.equal(reply.result, null);
    assert.match(reply.result?.namespace || '', /^[a-f0-9]{64}$/);
    const second = await connect(VALID_V6);
    assert.equal(second.outcome, 'open');
    t.after(() => second.ws.terminate());
    assert.deepEqual(await request(second.ws, 'thread-scope:get'), reply);
    assert.equal((await connect({ 'tailscale-user-login': 'other@example.test' })).status, 401);
    assert.equal((await connect({ Origin: 'https://other.example.test' })).status, 403);
  });
}

for (const partial of [false, true]) test('shutdown closes idle browser, partial request = ' + partial, async t => {
  const host = await startHost(t, TS_ARGS);
  const accepted = require('node:events').once(host.server, 'connection');
  const socket = require('node:net').connect(host.port, '127.0.0.1');
  await require('node:events').once(socket, 'connect');
  const [peer] = await accepted;
  if (partial) {
    const received = require('node:events').once(peer, 'data');
    socket.write('GET / HTTP/1.1\r\n');
    await received;
  }
  let timer;
  try {
    await Promise.race([host.close(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('shutdown blocked on silent connection')), 1500);
    })]);
  } finally { clearTimeout(timer); socket.destroy(); }
});

test('Funnel cannot reach a direct local host or its login page', async t => {
  const headers = { 'Tailscale-Funnel-Request': '' };
  const host = await startHost(t);
  assert.equal((await get(host.port, '/', headers)).status, 403);
  const result = await tryWs(host.port, { ...headers, Origin: host.url });
  result.ws?.terminate();
  assert.equal(result.status, 403);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-token-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'token');
  fs.writeFileSync(file, 'fixture\n');
  const login = await startHost(t, ['--token-file', file]);
  assert.equal((await get(login.port, '/login')).status, 200);
  assert.equal((await get(login.port, '/login', headers)).status, 403);
});
