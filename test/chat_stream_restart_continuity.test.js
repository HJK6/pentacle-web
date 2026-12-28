const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

function fixture(t) {
  class Socket extends EventEmitter {
    static OPEN = 1;
    static instances = [];
    constructor() { super(); this.readyState = 1; this.sent = []; Socket.instances.push(this); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    ping() {}
    terminate() { this.readyState = 3; }
  }
  const file = require.resolve('../main/chat_stream_client');
  const original = Module._load;
  delete require.cache[file];
  Module._load = function (name, parent, isMain) {
    return name === 'ws' ? Socket : original.call(this, name, parent, isMain);
  };
  let client;
  try { client = require(file); } finally { Module._load = original; }
  const frames = [];
  client._readToken = () => '';
  client.init({ chatStream: { url: 'ws://fixture' } }, frame => frames.push({ ...frame, transportReady: client.connected }));
  t.after(() => client.destroy());
  function open(socket = Socket.instances.at(-1)) {
    socket.emit('open');
    socket.emit('message', JSON.stringify({ type: 'welcome' }));
    return socket;
  }
  function ready(socket) {
    socket.emit('message', JSON.stringify({ type: 'snapshot', events: [], sessions: [] }));
  }
  const socket = open(); ready(socket);
  function drop(code = 1001) { socket.readyState = 3; socket.emit('close', code, Buffer.from('going away')); }
  return { client, frames, socket, Socket, open, ready, drop };
}

test('a lane-show delta from the daemon socket settles the matching command', async t => {
  const f=fixture(t), frames=require('./fixtures/lane_delta_frames.json');
  const full=frames.steps.find(step=>step.reply.type==='work_lanes.show.ok').reply;
  const delta=frames.steps.find(step=>step.reply.type==='work_lanes.show.delta').reply;
  const initial=f.client.workLanesShow(full.lane.lane_id,{changedAfter:''});
  let request=f.socket.sent.findLast(item=>item.type==='work_lanes.show');
  f.socket.emit('message',JSON.stringify({...full,request_id:request.request_id}));
  assert.equal((await initial).type,'work_lanes.show.ok');
  const pending=f.client.workLanesShow(delta.lane_id,{changedAfter:delta.base_cursor});
  request=f.socket.sent.findLast(item=>item.type==='work_lanes.show');
  let result=null; const outcome=pending.then(value=>{result=value;},()=>{});
  f.socket.emit('message',JSON.stringify({...delta,request_id:request.request_id}));
  await new Promise(resolve=>setImmediate(resolve));
  if (!result) f.client._rejectPending('test cleanup');
  assert.equal(result?.type,'work_lanes.show.delta','the socket message reaches the command router');
  await outcome;
});

test('normal daemon shutdown preserves the current view through a brief authenticated recovery', t => {
  const f = fixture(t);
  f.drop();
  assert.equal(f.client.connected, false, 'the transport is really unavailable');
  assert.equal(f.client.snapshot().connected, true, 'the open conversation remains usable while recovery is pending');
  assert.equal(f.frames.some(frame => frame.connected === false), false, 'no reconnect banner for the brief restart');
  f.client._connect();
  const next = f.open(); f.ready(next);
  assert.equal(f.client.connected, true);
  assert.equal(f.frames.some(frame => frame.connected === false), false);
});

test('same-key replay is signaled only after authentication, never at socket-open', async t => {
  const f = fixture(t);
  const pending = f.client.sendMessage({ host: 'fixture', sessionName: 'owned', text: 'accepted before the lost reply', requestId: 'stable-request', optimisticId: 'stable-message' });
  f.drop();
  await assert.rejects(pending, error => error.error === 'Stream disconnected');
  const count = f.frames.filter(frame => frame.type === '__reconnect').length;
  f.client._connect();
  const next = f.open();
  assert.equal(f.frames.filter(frame => frame.type === '__reconnect').length, count, 'opening transport cannot trigger replay');
  f.ready(next);
  const recovered = f.frames.filter(frame => frame.type === '__reconnect');
  assert.equal(recovered.length, count + 1);
  assert.equal(recovered.at(-1).transportReady, true, 'replay can now reach the daemon receipt dedupe');
  const replay = f.client.sendMessage({ host: 'fixture', sessionName: 'owned', text: 'accepted before the lost reply', requestId: 'stable-request', optimisticId: 'stable-message' });
  assert.equal(next.sent.at(-1).request_id, 'stable-request');
  next.emit('message', JSON.stringify({ type: 'send.result', request_id: 'stable-request', delivery: 'landed', submission_confirmed: true }));
  assert.equal((await replay).submission_confirmed, true);
});

test('send during normal restart stays recoverable under its original identity', async t => {
  const f = fixture(t); f.drop();
  await assert.rejects(f.client.sendMessage({ host: 'fixture', sessionName: 'owned', text: 'queued while reconnecting', requestId: 'new-request', optimisticId: 'new-message' }),
    error => error.error === 'Stream disconnected', 'the existing optimistic reducer treats the offline attempt as transient');
  assert.equal(f.socket.sent.filter(frame => frame.type === 'send').length, 0, 'unaccepted input is never reported delivered');
});

test('a new send cannot terminate the replacement socket while its handshake is pending', async t => {
  const f = fixture(t); f.drop(); f.client._connect();
  const next = f.Socket.instances.at(-1); next.emit('open');
  await assert.rejects(f.client.sendMessage({ host: 'fixture', sessionName: 'owned', text: 'during authentication', requestId: 'pending-ready', optimisticId: 'pending-message' }),
    error => error.error === 'Stream disconnected');
  assert.equal(next.readyState, f.Socket.OPEN, 'the focused liveness probe must leave authentication alone');
  next.emit('message', JSON.stringify({ type: 'welcome' })); f.ready(next);
  assert.equal(f.client.connected, true);
});

test('persistent outage becomes visible after the bounded recovery window', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t); f.drop();
  t.mock.timers.tick(4999);
  assert.equal(f.client.snapshot().connected, true);
  t.mock.timers.tick(1);
  assert.equal(f.client.snapshot().connected, false);
  assert.equal(f.frames.filter(frame => frame.connected === false).length, 1);
});

test('failed transport reconnects cannot extend the outage deadline', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t); f.drop(); t.mock.timers.tick(4000);
  f.client._connect(); const failed = f.Socket.instances.at(-1);
  failed.readyState = 3; failed.emit('close', 1006);
  t.mock.timers.tick(1000);
  assert.equal(f.client.snapshot().connected, false, 'the original five-second deadline still applies');
});

test('authentication failure interrupts the grace immediately and does not consume a replay generation', t => {
  const f = fixture(t); const generation = f.frames.find(frame => frame.type === '__reconnect').next_generation;
  f.drop(); f.client._connect(); const refused = f.open();
  refused.emit('message', JSON.stringify({ type: 'auth.error', error: 'operator_auth_v2_invalid' }));
  assert.equal(f.client.snapshot().connected, false);
  assert.equal(f.client.snapshot().error, 'operator_auth_v2_invalid');
  f.client._connect(); const next = f.open(); f.ready(next);
  assert.equal(f.frames.filter(frame => frame.type === '__reconnect').at(-1).generation, generation);
});

test('cold start and non-shutdown socket failure are not hidden', t => {
  const f = fixture(t); f.drop(1011);
  assert.equal(f.client.snapshot().connected, false);
  assert.equal(f.frames.some(frame => frame.connected === false), true);
});

const hostedUrl = 'https://viewer.example.ts.net:8444/';
const hostedPolicy = { tailnetSuffix: 'example.ts.net', pentacleOrigin: 'https://chat.example.ts.net' };
const { admitHostedUrl } = require('../renderer/dashboards/catalog_loader');
function readyWithoutSnapshot(f, extra = {}) {
 f.client._helloPayload = () => ({ subscribe: { snapshot: false } });
 f.client._connect(); const next = f.open();
 next.emit('message', JSON.stringify({ type: 'ready', snapshot: false, ...extra }));
 return next;
}
test('snapshot without policy then reconnect ready publishes current hosted admission', t => {
 const f = fixture(t); assert.equal(f.client.snapshot().hostedDashboardPolicy, null); f.drop();
 readyWithoutSnapshot(f, { hostedDashboardPolicy: hostedPolicy });
 assert.equal(admitHostedUrl(hostedUrl, f.client.snapshot().hostedDashboardPolicy), hostedUrl);
 assert.deepEqual(f.frames.filter(x => Object.hasOwn(x, 'hostedDashboardPolicy')).at(-1).hostedDashboardPolicy, hostedPolicy);
});
for (const [label, value] of [['absent', undefined], ['null', null], ['malformed', {}],
 ['refusing', { ...hostedPolicy, tailnetSuffix: 'other.ts.net' }]]) {
 test('snapshot-less ready ' + label + ' cannot retain old admitting policy', t => {
  const f = fixture(t);
  f.socket.emit('message', JSON.stringify({ type: 'snapshot', hostedDashboardPolicy: hostedPolicy })); f.drop();
  readyWithoutSnapshot(f, value === undefined ? {} : { hostedDashboardPolicy: value });
  assert.equal(admitHostedUrl(hostedUrl, f.client.snapshot().hostedDashboardPolicy), null);
 });
}
test('disconnect clears hosted policy even during graceful restart recovery', t => {
 const f = fixture(t);
 f.socket.emit('message', JSON.stringify({ type: 'snapshot', hostedDashboardPolicy: hostedPolicy })); f.drop();
 assert.equal(f.client.snapshot().hostedDashboardPolicy, null);
 assert.equal(f.frames.filter(x => Object.hasOwn(x, 'hostedDashboardPolicy')).at(-1).hostedDashboardPolicy, null);
});

test('snapshot missing policy publishes cleared policy to renderer', t => {
 const f = fixture(t);
 f.socket.emit('message', JSON.stringify({ type: 'snapshot', hostedDashboardPolicy: hostedPolicy }));
 f.ready(f.socket);
 assert.equal(f.client.snapshot().hostedDashboardPolicy, null);
 assert.equal(f.frames.at(-1).hostedDashboardPolicy, null);
});

test('actual restart handshake marks restart survivors for receipt lookup', t => {
  const f=fixture(t); f.drop(); f.client._connect(); const next=f.open(); f.ready(next);
  assert.equal(f.frames.filter(frame=>frame.type==='__reconnect').at(-1).daemon_restarted,true);
});

test('restart marker survives recovery grace expiry until authenticated handshake', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture(t); f.drop(); t.mock.timers.tick(5000);
  f.client._connect(); const next=f.open(); f.ready(next);
  assert.equal(f.frames.filter(frame=>frame.type==='__reconnect').at(-1).daemon_restarted,true);
});

test('ordinary non-restart reconnect does not claim a daemon restart', t => {
  const f=fixture(t); f.drop(1011); f.client._connect(); const next=f.open(); f.ready(next);
  assert.equal(f.frames.filter(frame=>frame.type==='__reconnect').at(-1).daemon_restarted,undefined);
});

const { createOperatorDocumentsAbility } = require('../renderer/next/composer_documents');
function browserDocuments(f) {
  const tracker = createOperatorDocumentsAbility(); let seen = 0;
  // Every host frame reaches the browser's tracker, as the Web host relays it.
  return () => { for (; seen < f.frames.length; seen++) tracker.frame(f.frames[seen]); return tracker.present(); };
}

test('a graceful restart withdraws operator documents at once and a daemon without them keeps them off', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t), documents = browserDocuments(f);
  f.socket.emit('message', JSON.stringify({ type: 'snapshot', events: [], sessions: [],
    capabilities: { operator_documents_v1: true, outbound_commit_v1: true } }));
  assert.equal(documents(), true, 'the connected snapshot offers documents');
  const before = f.frames.length;
  f.drop();
  assert.equal(f.client.snapshot().connected, true, 'the restart hold is unchanged');
  assert.equal(f.frames.some(frame => frame.connected === false), false, 'no disconnected frame during the hold');
  assert.equal(f.frames.slice(before).some(frame => Object.hasOwn(frame, 'hostedDashboardPolicy')), false, 'no dashboard policy to clear');
  assert.deepEqual(f.client.snapshot().capabilities, { outbound_commit_v1: true });
  assert.deepEqual(f.frames.slice(before).find(frame => frame.type === '__capabilities')?.capabilities, { outbound_commit_v1: true });
  assert.equal(documents(), false, 'the browser loses documents before the five-second hold ends');
  f.client._connect(); const next = f.open();
  next.emit('message', JSON.stringify({ type: 'snapshot', events: [], sessions: [], capabilities: { outbound_commit_v1: true } }));
  assert.equal(f.client.connected, true);
  assert.equal(documents(), false, 'a daemon without the ability offers none');
  t.mock.timers.tick(5000);
  assert.equal(documents(), false, 'documents stay off after reconnect');
  assert.equal(f.client.snapshot().capabilities.operator_documents_v1, undefined);
});

test('a graceful restart without operator documents publishes no capability frame', t => {
  const f = fixture(t);
  f.drop();
  assert.equal(f.frames.some(frame => frame.type === '__capabilities'), false);
  assert.equal(f.frames.some(frame => frame.connected === false), false);
});
