// After a reconnect, every tab reads each chat's newest 64 rows again. A page
// that starts above every row the tab held when it sent the read replaces them
// instead of merging above a gap, and older pages then start again from that
// page. Live rows that arrive meanwhile are kept but do not count. The real host
// client runs against a scripted daemon socket that, like today's daemon,
// knows no resume cursor, and each tab is a real store with its history reads.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { ChatStoreController } from '../renderer/src/chat_store_controller';

const nodeRequire = createRequire(path.join(process.cwd(), 'package.json'));

class Socket extends EventEmitter {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 1;
  sent: any[] = [];
  constructor() { super(); Socket.instances.push(this); }
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  terminate() { this.readyState = 3; }
  close() { this.readyState = 3; }
  ping() {}
}

const moduleLoad = (Module as any)._load;
(Module as any)._load = function load(name: string, parent: unknown, isMain: boolean) {
  return name === 'ws' ? Socket : moduleLoad.call(this, name, parent, isMain);
};
let client: any;
try { client = nodeRequire('./main/chat_stream_client'); } finally { (Module as any)._load = moduleLoad; }
const { createChatHistory } = nodeRequire('./renderer/next/chat_history');

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const streams: string[] = [];
let sink: (frame: any) => void = () => {};
client._readToken = () => '';
client.init({ chatStream: { url: 'fixture' } }, (frame: any) => sink(frame));
after(() => client.destroy());

const session = (id: string) => ({ stream_id: id, host: 'h', session_name: id.slice(2), provider: 'claude', session_generation: 'g1' });
const ev = (seq: number, stream: string, text = `Reply number ${seq}`) => ({
  ...session(stream), daemon_seq: seq, kind: 'ASSISTANT', text, message_id: `${stream}-${seq}`,
  timestamp: new Date(1_800_000_000_000 + seq * 1000).toISOString(),
});
const range = (from: number, to: number, stream: string) => Array.from({ length: to - from + 1 }, (_, i) => ev(from + i, stream));

function handshake() {
  const socket = Socket.instances.at(-1)!;
  socket.emit('open');
  socket.emit('message', JSON.stringify({ type: 'welcome', min_protocol_version: 2, max_protocol_version: 2 }));
  socket.emit('message', JSON.stringify({ type: 'snapshot', sessions: streams.map(session), events: [] }));
  return socket;
}

type Tab = ReturnType<typeof makeTab>;
function makeTab(ids: string[]) {
  const store = new ChatStoreController();
  store.applyFrame({ type: 'snapshot', sessions: streams.map(session), events: [] });
  const timers: { fn: () => void; ms: number }[] = [];
  const history = createChatHistory({
    cc: { requestStreamEvents: (args: any) => client.requestStreamEvents(args) },
    store, onChange() {}, logger: { warn() {}, info() {} }, setTimer: (fn: () => void, ms: number) => timers.push({ fn, ms }),
  });
  return {
    store, history, timers, ids,
    // The order the page applies a host frame in (entry.js onChatStreamFrame).
    frame(frame: any) {
      store.applyFrame(frame);
      history.frame?.(frame);
      if (frame?.type === '__reconnect') history.reconnected();
    },
    seqs(stream: string) {
      return store.getState().events.filter(e => e.stream_id === stream && Number.isInteger(e.daemon_seq))
        .map(e => e.daemon_seq).sort((a, b) => a - b);
    },
    text(stream: string, seq: number) {
      return store.getState().events.find(e => e.stream_id === stream && e.daemon_seq === seq)?.text;
    },
  };
}

let counter = 0;
function world(count = 1) {
  counter += 1;
  const ids = Array.from({ length: count }, (_, i) => `h:t${counter}s${i}`);
  streams.push(...ids);
  const tabs: Tab[] = [];
  sink = frame => { for (const tab of tabs) tab.frame(frame); };
  // A dropped socket settles every read still in flight, as the real close does.
  client._rejectPending('Stream disconnected');
  client._connect();
  let socket = handshake();
  const api = {
    ids,
    tab(focus = [ids[0]]) {
      const tab = makeTab(ids);
      tabs.push(tab);
      tab.history.setConnected(true);
      tab.history.focus(focus);
      return tab;
    },
    socket: () => socket,
    // The daemon restarts: the host reconnects and every tab sees __reconnect.
    reconnect() { client._rejectPending('Stream disconnected'); client._connect(); socket = handshake(); },
    requests(stream: string) { return socket.sent.filter(m => m.type === 'request_stream_events' && m.stream_id === stream); },
    last(stream: string) { return api.requests(stream).at(-1); },
    reply(request: any, events: any[], extra: Record<string, unknown> = {}) {
      socket.emit('message', JSON.stringify({ type: 'request_stream_events.ok', stream_id: request.stream_id, events, complete: true, request_id: request.request_id, ...extra }));
    },
    live(event: any) { socket.emit('message', JSON.stringify({ type: 'chat.event', event })); },
  };
  return api;
}

const seqs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// A tab that read 1-100 of its chat, so older pages are still to come below 1.
async function loaded(w: ReturnType<typeof world>, focus?: string[]) {
  const tab = w.tab(focus);
  for (const stream of focus || [w.ids[0]]) w.reply(w.last(stream), range(1, 100, stream));
  await flush();
  return tab;
}

test('(a) a disconnect that missed more than 64 rows ends with no hole', async () => {
  const w = world();
  const tab = await loaded(w);
  w.reconnect();
  const request = w.last(w.ids[0]);
  assert.equal(request.limit, 64);
  assert.equal(request.before_daemon_seq, undefined);
  w.reply(request, range(237, 300, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(237, 300));
  assert.equal(tab.history.hasOlder(w.ids[0]), true);
});

test('(a2) a page that starts right after the newest held row still replaces, since seqs are not dense', async () => {
  const w = world();
  const tab = await loaded(w);
  w.reconnect();
  w.reply(w.last(w.ids[0]), range(101, 164, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(101, 164));
});

test('(b) a short disconnect merges with no duplicates and keeps older pages', async () => {
  const w = world();
  const tab = await loaded(w);
  w.reconnect();
  w.reply(w.last(w.ids[0]), range(37, 100, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(1, 100), 'nothing new: the held rows stay');
  w.reconnect();
  w.reply(w.last(w.ids[0]), range(51, 114, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(1, 114), 'an overlapping page merges once');
  void tab.history.loadOlder(w.ids[0], () => true);
  assert.equal(w.last(w.ids[0]).before_daemon_seq, 1, 'older paging carries on from the held rows');
});

test('(c) scrolling back after a replace pages older history from the new floor', async () => {
  const w = world();
  const tab = await loaded(w);
  w.reconnect();
  w.reply(w.last(w.ids[0]), range(237, 300, w.ids[0]));
  await flush();
  void tab.history.loadOlder(w.ids[0], () => true);
  const older = w.last(w.ids[0]);
  assert.equal(older.before_daemon_seq, 237);
  w.reply(older, range(173, 236, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(173, 300));
  void tab.history.loadOlder(w.ids[0], () => true);
  assert.equal(w.last(w.ids[0]).before_daemon_seq, 173);
});

test('(d) every tab on the connection replaces, and each pages from the floor', async () => {
  const w = world();
  const one = await loaded(w);
  const two = w.tab();
  w.reply(w.last(w.ids[0]), range(1, 100, w.ids[0]));
  await flush();
  w.reconnect();
  const reads = w.requests(w.ids[0]);
  assert.equal(reads.length, 2, 'each tab reads the chat again');
  w.reply(reads[0], range(237, 300, w.ids[0]));
  await flush();
  for (const tab of [one, two]) assert.deepEqual(tab.seqs(w.ids[0]), seqs(237, 300));
  w.reply(reads[1], range(237, 300, w.ids[0]));
  await flush();
  for (const tab of [one, two]) assert.deepEqual(tab.seqs(w.ids[0]), seqs(237, 300), 'the second page merges');
  void two.history.loadOlder(w.ids[0], () => true);
  assert.equal(w.last(w.ids[0]).before_daemon_seq, 237);
});

test('(e) a live row that arrives during the read survives the replace', async () => {
  const w = world();
  const tab = await loaded(w);
  w.reconnect();
  const request = w.last(w.ids[0]);
  w.live(ev(301, w.ids[0]));
  w.reply(request, range(237, 300, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(237, 301));
});

test('(f) a live row older than every held row is not applied', async () => {
  const w = world();
  const tab = w.tab();
  w.reply(w.last(w.ids[0]), range(37, 100, w.ids[0]));
  await flush();
  w.live(ev(5, w.ids[0]));
  w.live(ev(101, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(37, 101));
});

test('(g) an older page answered after a replace is not applied under the gap', async () => {
  const w = world();
  const one = w.tab();
  w.reply(w.last(w.ids[0]), range(37, 100, w.ids[0]));
  await flush();
  void one.history.loadOlder(w.ids[0], () => true);
  const older = w.last(w.ids[0]);
  assert.equal(older.before_daemon_seq, 37);
  // A second tab opens the chat, and its read finds rows the first never got.
  const two = w.tab();
  w.reply(w.last(w.ids[0]), range(237, 300, w.ids[0]));
  await flush();
  w.reply(older, range(1, 36, w.ids[0]));
  await flush();
  for (const tab of [one, two]) assert.deepEqual(tab.seqs(w.ids[0]), seqs(237, 300));
  void one.history.loadOlder(w.ids[0], () => true);
  assert.equal(w.last(w.ids[0]).before_daemon_seq, 237);
});

test('(h) a chunked reply from a daemon without a resume cursor replaces the same way', async () => {
  const w = world();
  const tab = await loaded(w);
  w.reconnect();
  const request = w.last(w.ids[0]);
  assert.equal(request.after_daemon_seq, undefined);
  for (const chunk of [range(257, 300, w.ids[0]), range(237, 256, w.ids[0])]) {
    w.socket().emit('message', JSON.stringify({ type: 'request_stream_events.chunk', stream_id: w.ids[0], events: chunk, complete: false, request_id: request.request_id }));
  }
  w.reply(request, []);
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(237, 300));
  void tab.history.loadOlder(w.ids[0], () => true);
  assert.equal(w.last(w.ids[0]).before_daemon_seq, 237);
});

test('(i) live rows committed during the read and inside the page do not hide the gap', async () => {
  const w = world();
  const tab = await loaded(w);
  w.reconnect();
  const request = w.last(w.ids[0]);
  for (let seq = 301; seq <= 305; seq++) w.live(ev(seq, w.ids[0]));
  w.reply(request, range(242, 305, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(242, 305));
  void tab.history.loadOlder(w.ids[0], () => true);
  assert.equal(w.last(w.ids[0]).before_daemon_seq, 242);
});

test('(i2) a tab that opens the chat while the read is in flight compares with what it held at the reconnect', async () => {
  const w = world();
  const two = w.tab([]);
  const one = w.tab();
  w.reply(w.last(w.ids[0]), range(1, 100, w.ids[0]));
  await flush();
  assert.deepEqual(two.seqs(w.ids[0]), seqs(1, 100), 'the other tab holds the chat without showing it');
  w.reconnect();
  for (let seq = 301; seq <= 305; seq++) w.live(ev(seq, w.ids[0]));
  two.history.focus([w.ids[0]]);
  const [first, second] = w.requests(w.ids[0]);
  assert.ok(first && second, 'both tabs read the chat');
  w.reply(first, range(242, 305, w.ids[0]));
  await flush();
  w.reply(second, range(242, 305, w.ids[0]));
  await flush();
  for (const tab of [one, two]) assert.deepEqual(tab.seqs(w.ids[0]), seqs(242, 305));
  void two.history.loadOlder(w.ids[0], () => true);
  assert.equal(w.last(w.ids[0]).before_daemon_seq, 242);
});

test('(i3) a second reconnect during the read still compares with the rows held before the live ones', async () => {
  const w = world();
  const tab = await loaded(w);
  w.reconnect();
  for (let seq = 301; seq <= 305; seq++) w.live(ev(seq, w.ids[0]));
  w.reconnect();
  w.live(ev(306, w.ids[0]));
  w.reply(w.last(w.ids[0]), range(243, 306, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(243, 306));
});

test('(i4) a reconnect read that fails leaves the retry comparing with the rows held before it', async () => {
  const w = world();
  const tab = await loaded(w);
  w.reconnect();
  const request = w.last(w.ids[0]);
  w.socket().emit('message', JSON.stringify({ type: 'request_stream_events.error', request_id: request.request_id, error: 'server_overloaded' }));
  await flush();
  for (let seq = 301; seq <= 323; seq++) w.live(ev(seq, w.ids[0]));
  tab.history.retry(w.ids[0]);
  const retry = w.last(w.ids[0]);
  assert.notEqual(retry.request_id, request.request_id);
  w.reply(retry, range(260, 323, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(260, 323));
});

test('(j) a one-row probe for unresolved sends merges, and does not spend the reconnect comparison', async () => {
  const w = world();
  const tab = await loaded(w);
  void client.requestStreamEvents({ streamId: w.ids[0], limit: 1 });
  w.reply(w.last(w.ids[0]), [ev(101, w.ids[0])]);
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(1, 101), 'a probe that finds the next row keeps the transcript');
  w.reconnect();
  const read = w.last(w.ids[0]);
  void client.requestStreamEvents({ streamId: w.ids[0], limit: 1 });
  const probe = w.last(w.ids[0]);
  assert.equal(probe.limit, 1);
  w.reply(probe, [ev(305, w.ids[0])]);
  await flush();
  w.reply(read, range(242, 305, w.ids[0]));
  await flush();
  assert.deepEqual(tab.seqs(w.ids[0]), seqs(242, 305));
});

test('(k) a live row above the newest held row is checked without scanning a long held history', () => {
  const id = 'h:long-history';
  const store = new ChatStoreController();
  store.applyFrame({ type: 'snapshot', sessions: [session(id)], events: [] });
  store.applyFrame({ type: 'stream_events', stream_id: id, events: range(1001, 3000, id) });
  const scans = () => (store as any).liveGuardScans;
  assert.equal(scans(), 0);
  for (let seq = 3001; seq <= 3050; seq++) store.applyFrame({ type: 'chat.event', event: ev(seq, id) });
  assert.equal(scans(), 0, 'rows above the newest held row need no scan');
  store.applyFrame({ type: 'chat.event', event: ev(5, id) });
  assert.equal(scans(), 1, 'a row below the newest is checked against the lowest held row');
  const held = store.getState().events.filter(e => e.stream_id === id && Number.isInteger(e.daemon_seq)).map(e => e.daemon_seq);
  assert.equal(held.includes(5), false, 'and one below every held row is not applied');
  assert.equal(held.includes(3050), true);
});

// The read-head record of one tab for one chat: 'none', null (held nothing
// when its latest read went out) or the newest durable seq it held then. Each
// step of tests (p1)-(p3) names a cell of the state table in spec § 11.
const head = (tab: Tab, stream: string) => {
  const heads = (tab.store as any).historyReadHeads as Map<string, number | null>;
  return heads.has(stream) ? heads.get(stream) : 'none';
};
const fail = (w: ReturnType<typeof world>, request: any) => w.socket().emit('message', JSON.stringify({
  type: 'request_stream_events.error', request_id: request.request_id, error: 'server_overloaded',
}));
const snapshot = (tab: Tab) => tab.frame({ type: 'snapshot', sessions: streams.map(session), events: [] });

test('(l) a chat first read as empty and then filled live still replaces across a later gap', async () => {
  const w = world();
  const S = w.ids[0];
  const tab = w.tab();
  w.reply(w.last(S), []);
  await flush();
  for (let seq = 1; seq <= 100; seq++) w.live(ev(seq, S));
  w.reconnect();
  const request = w.last(S);
  for (let seq = 301; seq <= 305; seq++) w.live(ev(seq, S));
  w.reply(request, range(242, 305, S));
  await flush();
  assert.deepEqual(tab.seqs(S), seqs(242, 305));
  void tab.history.loadOlder(S, () => true);
  assert.equal(w.last(S).before_daemon_seq, 242);
});

test('(l2) a chat whose first read failed, then filled live, replaces after a disconnect', async () => {
  const w = world();
  const S = w.ids[0];
  const tab = w.tab();
  const first = w.last(S);
  fail(w, first);
  await flush();
  for (let seq = 1; seq <= 100; seq++) w.live(ev(seq, S));
  tab.history.setConnected(false);
  w.reconnect();
  for (let seq = 301; seq <= 305; seq++) w.live(ev(seq, S));
  tab.history.setConnected(true);
  const request = w.last(S);
  assert.notEqual(request.request_id, first.request_id);
  w.reply(request, range(242, 305, S));
  await flush();
  assert.deepEqual(tab.seqs(S), seqs(242, 305));
});

test('(p1) read-head record, null column: first read, empty reply, snapshot, live rows, probe, a later read', async () => {
  const w = world();
  const S = w.ids[0];
  const tab = w.tab();
  assert.equal(head(tab, S), null, 'none + a latest read of a chat held empty -> null');
  w.reply(w.last(S), []);
  await flush();
  assert.equal(head(tab, S), null, 'null + an empty reply (no frame) -> null');
  snapshot(tab);
  assert.equal(head(tab, S), null, 'null + a snapshot -> null');
  for (let seq = 11; seq <= 100; seq++) w.live(ev(seq, S));
  assert.equal(head(tab, S), null, 'null + live rows above the ceiling -> null');
  w.live(ev(5, S));
  assert.equal(head(tab, S), null, 'null + a live row below the lowest held -> null');
  assert.deepEqual(tab.seqs(S), seqs(11, 100), 'and that row is not applied');
  void client.requestStreamEvents({ streamId: S, limit: 1 });
  w.reply(w.last(S), [ev(100, S)]);
  await flush();
  assert.equal(head(tab, S), null, 'null + a probe page -> null, merged');
  tab.history.focus([]);
  tab.history.focus([S]);
  assert.equal(head(tab, S), 100, 'null + a later latest read -> what the tab holds now');
});

test('(p2) read-head record, null column: .error, retry, reconnect, a second reconnect mid-read', async () => {
  const w = world();
  const S = w.ids[0];
  const tab = w.tab();
  fail(w, w.last(S));
  await flush();
  assert.equal(head(tab, S), null, 'null + .error -> null');
  tab.history.retry(S);
  assert.equal(head(tab, S), null, 'null + a retry read while holding nothing -> null');
  fail(w, w.last(S));
  await flush();
  w.reconnect();
  assert.equal(head(tab, S), null, 'null + a reconnect read while holding nothing -> null');
  for (let seq = 301; seq <= 305; seq++) w.live(ev(seq, S));
  w.reconnect();
  assert.equal(head(tab, S), 305, 'null + a second reconnect mid-read -> what the tab holds now');
  w.live(ev(306, S));
  w.reply(w.last(S), range(243, 306, S));
  await flush();
  assert.equal(head(tab, S), 'none', 'value + a page that overlaps -> none, merged');
  assert.deepEqual(tab.seqs(S), seqs(243, 306));
});

test('(p3) read-head record, none and value columns: live rows, probe, snapshot, reads, disconnects, pages', async () => {
  const w = world(2);
  const [S, T] = w.ids;
  const tab = w.tab();
  w.reply(w.last(S), range(11, 100, S));
  await flush();
  assert.equal(head(tab, S), 'none', 'null + a page that merges -> none');
  for (let seq = 101; seq <= 110; seq++) w.live(ev(seq, S));
  w.live(ev(5, S));
  assert.equal(head(tab, S), 'none', 'none + live rows above the ceiling or below the lowest held -> none');
  void client.requestStreamEvents({ streamId: S, limit: 1 });
  w.reply(w.last(S), [ev(111, S)]);
  await flush();
  snapshot(tab);
  assert.equal(head(tab, S), 'none', 'none + a probe page or a snapshot -> none');
  assert.deepEqual(tab.seqs(S), seqs(11, 111));
  tab.history.focus([]);
  tab.history.focus([S]);
  assert.equal(head(tab, S), 111, 'none + a latest read of a held chat -> the newest held seq');
  w.live(ev(112, S));
  w.live(ev(5, S));
  void client.requestStreamEvents({ streamId: S, limit: 1 });
  w.reply(w.last(S), [ev(113, S)]);
  await flush();
  snapshot(tab);
  assert.equal(head(tab, S), 111, 'value + live rows, a probe page or a snapshot -> value');
  tab.history.setConnected(false);
  assert.equal(head(tab, S), 111, 'value + a disconnect -> value');
  assert.equal(head(tab, T), 'none', 'none + a disconnect while holding nothing -> none');
  w.reconnect();
  tab.history.setConnected(true);
  assert.equal(head(tab, S), 111, 'value + a reconnect read -> value');
  assert.equal(head(tab, T), 'none', 'none + a reconnect of a chat neither held nor read -> none');
  tab.history.setConnected(false);
  w.reconnect();
  tab.history.setConnected(true);
  assert.equal(head(tab, S), 111, 'value + a second reconnect mid-read -> value');
  w.reply(w.last(S), range(50, 113, S));
  await flush();
  assert.equal(head(tab, S), 'none', 'value + a page that overlaps -> none, merged');
  assert.deepEqual(tab.seqs(S), seqs(11, 113));
  tab.history.setConnected(false);
  assert.equal(head(tab, S), 113, 'none + a disconnect while holding rows -> the newest held seq');
  w.reconnect();
  tab.history.setConnected(true);
  w.reply(w.last(S), range(237, 300, S));
  await flush();
  assert.equal(head(tab, S), 'none', 'value + a page above it -> none, replaced');
  assert.deepEqual(tab.seqs(S), seqs(237, 300));
});

test('a filtered first row still joins the next older page at the exact wire cursor', async () => {
  const w = world(), id = w.ids[0], tab = w.tab();
  const helper = { ...ev(37, id, 'Summarize the run'), kind: 'USER' };
  w.reply(w.last(id), [helper, ...range(38, 100, id)]);
  await flush();
  assert.deepEqual(tab.seqs(id), seqs(38, 100), 'the legacy suggestion stays hidden');
  void tab.history.loadOlder(id, () => true);
  const older = w.last(id);
  assert.equal(older.before_daemon_seq, 37);
  tab.frame({ type: 'stream_events', stream_id: id, before_daemon_seq: 36, events: [ev(35, id)] });
  assert.deepEqual(tab.seqs(id), seqs(38, 100), 'a different boundary cannot skip a gap');
  w.reply(older, range(1, 36, id));
  await flush();
  assert.deepEqual(tab.seqs(id), [...seqs(1, 36), ...seqs(38, 100)]);
});

test('a filtered cursor from a replaced window cannot join an older reply across a gap', async () => {
  const w = world(), id = w.ids[0], tab = w.tab();
  w.reply(w.last(id), [{ ...ev(37, id, 'Summarize the run'), kind: 'USER' }, ...range(38, 100, id)]);
  await flush();
  void tab.history.loadOlder(id, () => true);
  const older = w.last(id);
  assert.equal(older.before_daemon_seq, 37);
  const other = w.tab();
  w.reply(w.last(id), range(237, 300, id));
  await flush();
  w.reply(older, range(1, 36, id));
  await flush();
  for (const current of [tab, other]) assert.deepEqual(current.seqs(id), seqs(237, 300));
});
