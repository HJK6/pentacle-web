'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createChatHistory, hasRows, newTailRows } = require('../renderer/next/chat_history');

const flush = () => new Promise(resolve => setImmediate(resolve));

function open({ reply = () => ({ ok: true, received: 3, nextBeforeDaemonSeq: null }), rows = () => true } = {}) {
  const calls = [], pins = [], timers = [], changes = [];
  const expanded = [];
  const history = createChatHistory({
    cc: { requestStreamEvents: async args => { calls.push(args); return reply(args, calls.length); } },
    store: {
      setFocusedChatStreams: ids => pins.push([...ids]),
      setHistoryExpanded: id => expanded.push(id),
      selectSessionDetail: id => ({ transcriptItems: rows(id) ? [{ id: 'row' }] : [{ id: 'fallback:preview' }], remainingCount: 0 }),
    },
    onChange: id => changes.push(id),
    logger: { warn() {}, info() {} },
    setTimer: (fn, ms) => timers.push({ fn, ms }),
  });
  return { history, calls, pins, timers, changes, expanded, ids: () => calls.map(call => call.streamId) };
}

test('a chat on screen is pinned in the store at once and read when the connection is up', async () => {
  let held = false;
  const s = open({ rows: () => held });
  s.history.focus(['a:1', undefined, 'a:1']);
  assert.deepEqual(s.pins, [['a:1']]);
  assert.deepEqual(s.ids(), [], 'nothing is asked of a daemon that is not connected');
  assert.equal(s.history.status('a:1').message, 'Reconnecting…');
  s.history.setConnected(true);
  s.history.focus(['a:1']); s.history.focus(['a:1']);
  assert.deepEqual(s.ids(), ['a:1']);
  assert.deepEqual(s.pins, [['a:1']], 'the same chats are not pinned again');
  assert.equal(s.history.status('a:1').message, 'Loading messages…');
  await flush();
  held = true;
  assert.deepEqual(s.changes, ['a:1']);
  assert.deepEqual(s.history.status('a:1'), { message: '', retry: false });
});

test('a chat that left the screen is read again when it returns, and a reconnect reads every open chat', async () => {
  const s = open();
  s.history.setConnected(true);
  s.history.focus(['a:1', 'a:2']);
  await flush();
  s.history.focus(['a:1']);
  s.history.focus(['a:1', 'a:2']);
  assert.deepEqual(s.ids(), ['a:1', 'a:2', 'a:2']);
  await flush();
  s.history.setConnected(false);
  s.history.setConnected(true);
  assert.deepEqual(s.ids().slice(3), ['a:1', 'a:2']);
});

test('a read that fails or comes back empty retries on a bounded backoff, then offers Retry', async () => {
  let rows = false;
  const s = open({ reply: () => ({ ok: false, error: 'busy' }), rows: () => rows });
  s.history.setConnected(true);
  s.history.focus(['a:1']);
  await flush();
  assert.equal(s.history.status('a:1').message, 'Loading messages…');
  for (let attempt = 0; attempt < 5; attempt++) {
    s.history.focus(['a:1']);
    assert.equal(s.timers.length, attempt + 1, 'one retry is pending at a time');
    s.timers[attempt].fn();
    await flush();
  }
  assert.deepEqual(s.timers.map(timer => timer.ms), [1000, 2000, 4000, 8000, 16000]);
  s.history.focus(['a:1']);
  assert.equal(s.timers.length, 5, 'the budget is spent');
  assert.deepEqual(s.history.status('a:1'), { message: 'Messages could not be loaded.', retry: true });
  rows = true;
  assert.deepEqual(s.history.status('a:1'), { message: 'Messages could not be loaded.', retry: true }, 'held rows do not hide a failed read');
  const before = s.calls.length;
  s.history.retry('a:1');
  assert.equal(s.calls.length, before + 1, 'Retry starts a fresh read');
});

test('a retry is dropped once its chat has left the screen', async () => {
  const s = open({ rows: () => false });
  s.history.setConnected(true);
  s.history.focus(['a:1']);
  await flush();
  s.history.focus(['a:1']);
  assert.equal(s.timers.length, 1);
  s.history.focus([]);
  s.timers[0].fn();
  assert.deepEqual(s.ids(), ['a:1']);
});

test('older pages are asked for only while the daemon has more, with the store told to keep them', async () => {
  const s = open({ reply: (args, n) => n === 1 ? { ok: true, received: 500, nextBeforeDaemonSeq: 900 }
    : { ok: true, received: 20, nextBeforeDaemonSeq: null, exhausted: true } });
  s.history.setConnected(true);
  s.history.focus(['a:1']);
  await flush();
  assert.equal(s.history.hasOlder('a:1'), true);
  const loading = s.history.loadOlder('a:1', () => true);
  assert.equal(s.history.loadingOlder('a:1'), true);
  await loading;
  assert.deepEqual(s.calls[1], { streamId: 'a:1', beforeDaemonSeq: 900, limit: 64 });
  assert.deepEqual(s.expanded, ['a:1']);
  assert.equal(s.history.hasOlder('a:1'), false);
  assert.equal(s.history.loadingOlder('a:1'), false);
});

test('a chat read back to its start offers earlier messages again after it leaves and returns', async () => {
  const s = open({ reply: args => args.beforeDaemonSeq ? { ok: true, received: 20, nextBeforeDaemonSeq: null, exhausted: true }
    : { ok: true, received: 500, nextBeforeDaemonSeq: 900 } });
  s.history.setConnected(true);
  s.history.focus(['a:1']);
  await flush();
  await s.history.loadOlder('a:1', () => true);
  assert.equal(s.history.hasOlder('a:1'), false);
  s.history.focus([]);
  s.history.focus(['a:1']);
  await flush();
  assert.equal(s.history.hasOlder('a:1'), true, 'the store may have dropped the older rows, so they can be asked for again');
  await s.history.loadOlder('a:1', () => true);
  assert.deepEqual(s.calls.at(-1), { streamId: 'a:1', beforeDaemonSeq: 900, limit: 64 }, 'paging restarts from the fresh read');
});

test('a preview or an answered question is not history, and only rows below the last newest one extend the window', () => {
  assert.equal(hasRows({ transcriptItems: [{ id: 'fallback:x' }, { id: 'q', eventCase: 'agent-question-answer' }] }, () => null), false);
  assert.equal(hasRows({ transcriptItems: [{ id: 'm1' }] }, () => null), true);
  assert.equal(hasRows({ transcriptItems: [], remainingCount: 4 }, () => ({ transcriptItems: [{ id: 'm0' }] })), true);
  const items = ['m1', 'm2', 'm3', 'm4'].map(id => ({ id }));
  assert.equal(newTailRows(items, 'm2'), 2);
  assert.equal(newTailRows(items, 'm4'), 0);
  assert.equal(newTailRows(items, null), 0);
  assert.equal(newTailRows(items, 'gone'), 0, 'earlier rows arriving above do not count');
});

test('an empty first read does not hide older history once a retry reaches it', async () => {
  let rows = false;
  const s = open({ rows: () => rows, reply: (args, n) => args.beforeDaemonSeq ? { ok: true, received: 20, nextBeforeDaemonSeq: null, exhausted: true }
    : n === 1 ? { ok: true, received: 0, nextBeforeDaemonSeq: null } : { ok: true, received: 500, nextBeforeDaemonSeq: 1000 } });
  s.history.setConnected(true);
  s.history.focus(['a:1']);
  await flush();
  assert.equal(s.history.hasOlder('a:1'), false, 'nothing older is known after an empty read');
  s.history.focus(['a:1']);
  assert.equal(s.timers.length, 1, 'the empty read retries');
  s.timers[0].fn();
  rows = true;
  await flush();
  assert.deepEqual(s.history.status('a:1'), { message: '', retry: false });
  assert.equal(s.history.hasOlder('a:1'), true, 'the full reply sets the older boundary');
  await s.history.loadOlder('a:1', () => true);
  assert.deepEqual(s.calls.at(-1), { streamId: 'a:1', beforeDaemonSeq: 1000, limit: 64 });
});

test('a fresh read after paging keeps the deeper place it reached', async () => {
  const s = open({ reply: args => args.beforeDaemonSeq === 900 ? { ok: true, received: 500, nextBeforeDaemonSeq: 400 }
    : args.beforeDaemonSeq ? { ok: true, received: 20, nextBeforeDaemonSeq: null, exhausted: true }
    : { ok: true, received: 500, nextBeforeDaemonSeq: 900 } });
  s.history.setConnected(true);
  s.history.focus(['a:1']);
  await flush();
  await s.history.loadOlder('a:1', () => true);
  s.history.reconnected();
  await flush();
  await s.history.loadOlder('a:1', () => true);
  assert.deepEqual(s.calls.at(-1), { streamId: 'a:1', beforeDaemonSeq: 400, limit: 64 }, 'the store still holds the rows above 400');
});

test('older pages stop when the chat that asked for them is no longer wanted', async () => {
  let release;
  const s = open({ reply: (args, n) => n === 1 ? { ok: true, received: 500, nextBeforeDaemonSeq: 900 }
    : args.beforeDaemonSeq === 900 ? new Promise(resolve => { release = () => resolve({ ok: true, received: 500, nextBeforeDaemonSeq: 400 }); })
    : { ok: true, received: 20, nextBeforeDaemonSeq: null, exhausted: true } });
  s.history.setConnected(true);
  s.history.focus(['a:1']);
  await flush();
  let wanted = true;
  const loading = s.history.loadOlder('a:1', () => false, () => wanted);
  await flush();
  wanted = false;
  release();
  await loading;
  assert.deepEqual(s.calls.map(call => call.beforeDaemonSeq ?? null), [null, 900], 'no page is asked for after the reader left');
  assert.equal(s.history.loadingOlder('a:1'), false);
});

test('a daemon reconnect with no disconnect in between reads every open chat again', async () => {
  const s = open();
  s.history.setConnected(true);
  s.history.focus(['a:1', 'a:2']);
  await flush();
  s.history.reconnected();
  assert.deepEqual(s.ids(), ['a:1', 'a:2', 'a:1', 'a:2']);
  await flush();
  s.history.focus(['a:1', 'a:2']);
  assert.equal(s.calls.length, 4, 'each chat is read once per connection');
});

test('a positively complete zero-event page settles as an empty conversation', async () => {
  const s = open({ reply: () => ({ ok: true, complete: true, received: 0 }), rows: () => false });
  s.history.setConnected(true);
  s.history.focus(['a:1']);
  await flush();
  s.history.focus(['a:1']);
  assert.deepEqual(s.history.status('a:1'), { message: '', retry: false });
  assert.equal(s.timers.length, 0);
});

test('an empty page without positive completion still retries', async () => {
  const s = open({ reply: () => ({ ok: true, received: 0 }), rows: () => false });
  s.history.setConnected(true);
  s.history.focus(['a:1']);
  await flush();
  s.history.focus(['a:1']);
  assert.equal(s.history.status('a:1').message, 'Loading messages…');
  assert.equal(s.timers.length, 1);
});

test('automatic older reads use only remaining retention room and never expand the store', async () => {
  const calls = [], expanded = [], events = Array.from({ length: 1190 }, (_, i) => ({ daemon_seq: 1000 + i }));
  const store = { getState: () => ({ eventBucketsByStream: { a: { events } } }), setFocusedChatStreams() {},
    setHistoryExpanded: id => expanded.push(id), selectSessionDetail: () => ({ transcriptItems: [{ id: 'held' }], remainingCount: 0 }) };
  const history = createChatHistory({ store, cc: { requestStreamEvents: async args => { calls.push(args); return args.beforeDaemonSeq
    ? { ok: true, received: 10, nextBeforeDaemonSeq: 990 } : { ok: true, received: 64, nextBeforeDaemonSeq: 1000 }; } }, onChange() {} });
  history.setConnected(true); history.focus(['a']); await flush();
  await history.loadOlderPage('a');
  assert.deepEqual(calls[1], { streamId: 'a', beforeDaemonSeq: 1000, limit: 10 });
  assert.deepEqual(expanded, []);
});

for (const more of [1, 1198]) test(`an evicted retained edge restores Earlier after a known history start, ${more + 2} rows`, async () => {
  const calls = [], events = [{ daemon_seq: 11 }, { daemon_seq: 14 }, ...Array.from({ length: more }, (_, i) => ({ daemon_seq: 20 + i }))];
  const store = { getState: () => ({ eventBucketsByStream: { a: { events } } }), setFocusedChatStreams() {}, setHistoryExpanded() {},
    selectSessionDetail: () => ({ transcriptItems: [{ id: 'held' }], remainingCount: 0 }) };
  const history = createChatHistory({ store, cc: { requestStreamEvents: async args => { calls.push(args); return args.beforeDaemonSeq
    ? { ok: true, received: 2, nextBeforeDaemonSeq: 11, exhausted: true } : { ok: true, received: 3, nextBeforeDaemonSeq: 11, exhausted: true }; } }, onChange() {} });
  history.setConnected(true); history.focus(['a']); await flush();
  assert.equal(history.hasOlder('a'), false);
  events.shift();
  assert.equal(history.hasOlder('a'), true);
  await history.loadOlder('a', () => true);
  assert.equal(calls[1].beforeDaemonSeq, 14);
});

test('a full retained stream makes automatic fill stop without consuming its older cursor', async () => {
  const calls = [], expanded = [], events = Array.from({ length: 1200 }, (_, i) => ({ daemon_seq: 1000 + i }));
  const store = { getState: () => ({ eventBucketsByStream: { a: { events } } }), setFocusedChatStreams() {},
    setHistoryExpanded: id => expanded.push(id), selectSessionDetail: () => ({ transcriptItems: [], remainingCount: 0 }) };
  const history = createChatHistory({ store, cc: { requestStreamEvents: async args => { calls.push(args); return args.beforeDaemonSeq
    ? { ok: true, received: 20, nextBeforeDaemonSeq: 980, exhausted: true } : { ok: true, received: 64, nextBeforeDaemonSeq: 1000 }; } }, onChange() {}, logger: { warn() {}, info() {} } });
  history.setConnected(true); history.focus(['a']); await flush();
  assert.deepEqual(await history.loadOlderPage('a'), { ok: false, full: true });
  assert.equal(calls.length, 1); assert.deepEqual(expanded, []); assert.equal(history.hasOlder('a'), true);
  await history.loadOlder('a', () => true);
  assert.equal(calls[1].beforeDaemonSeq, 1000); assert.deepEqual(expanded, ['a']);
});

test('a live eviction racing an automatic page uses the retained edge on the next manual read', async () => {
  const calls = [], events = Array.from({ length: 1198 }, (_, i) => ({ daemon_seq: 1000 + i }));
  const store = { getState: () => ({ eventBucketsByStream: { a: { events } } }), setFocusedChatStreams() {}, setHistoryExpanded() {},
    selectSessionDetail: () => ({ transcriptItems: [{ id: 'held' }], remainingCount: 0 }) };
  const history = createChatHistory({ store, cc: { requestStreamEvents: async args => {
    calls.push(args);
    if (!args.beforeDaemonSeq) return { ok: true, received: 64, nextBeforeDaemonSeq: 1000 };
    if (calls.length === 2) { events.splice(0, 2); events.push({daemon_seq: 4000}, {daemon_seq: 4001}); return { ok: true, received: 2, nextBeforeDaemonSeq: 980 }; }
    return { ok: true, received: 2, nextBeforeDaemonSeq: 1000 };
  } }, onChange() {} });
  history.setConnected(true); history.focus(['a']); await flush();
  await history.loadOlderPage('a');
  assert.equal(history.hasOlder('a'), true);
  await history.loadOlder('a', () => true);
  assert.equal(calls[2].beforeDaemonSeq, 1002);
});

test('automatic paging requests one filtered page and stops on failure without expanding', async () => {
  const calls = [], expanded = [];
  const store = { getState: () => ({ eventBucketsByStream: { a: { events: [{ daemon_seq: 100 }] } } }), setFocusedChatStreams() {},
    setHistoryExpanded: id => expanded.push(id), selectSessionDetail: () => ({ transcriptItems: [], remainingCount: 0 }) };
  const history = createChatHistory({ store, cc: { requestStreamEvents: async args => {
    calls.push(args);
    if (!args.beforeDaemonSeq) return { ok: true, received: 64, nextBeforeDaemonSeq: 100 };
    if (calls.length === 2) return { ok: true, received: 64, nextBeforeDaemonSeq: 60 };
    return { ok: false, error: 'offline' };
  } }, onChange() {}, logger: { warn() {}, info() {} } });
  history.setConnected(true); history.focus(['a']); await flush();
  assert.equal(history.canFill('a'), true);
  assert.deepEqual(await history.loadOlderPage('a'), { ok: true, before: 100, next: 60, received: 64 });
  assert.equal(calls.length, 2, 'a filtered page does not trigger an uncontrolled second read');
  assert.deepEqual(await history.loadOlderPage('a'), { ok: false });
  assert.deepEqual(expanded, []);
  history.setConnected(false); assert.equal(history.canFill('a'), false);
});

test('a pending automatic page cannot continue after the reader switches chats', async () => {
  let release;
  const calls=[], expanded=[];
  const events=[{daemon_seq:100}];
  const store={getState:()=>({eventBucketsByStream:{a:{events}}}),setFocusedChatStreams(){},setHistoryExpanded:id=>expanded.push(id),
    selectSessionDetail:()=>({transcriptItems:[{id:'held'}],remainingCount:0})};
  const history=createChatHistory({store,onChange(){},cc:{requestStreamEvents:async args=>{calls.push(args);return args.beforeDaemonSeq
    ? new Promise(resolve=>{release=()=>resolve({ok:true,received:64,nextBeforeDaemonSeq:36});})
    : {ok:true,received:64,nextBeforeDaemonSeq:100};}}});
  history.setConnected(true); history.focus(['a']); await flush();
  const pending=history.loadOlderPage('a'); await flush(); history.focus([]); release(); await pending;
  assert.equal(calls.length,2); assert.deepEqual(expanded,[]); assert.equal(history.loadingOlder('a'),false);
});

test('Assistant reads opt in only on the unique primary and replace loaded evidence after a complete refresh', async () => {
  const stream = 'assistant:assistant', primary = { stream_id: stream, session_generation: 'exact' };
  const calls = [], updates = [], requests = [], timers = [];
  let retained = [];
  const history = createChatHistory({
    cc: { requestStreamEvents(args) { calls.push(args); return new Promise(resolve => requests.push(resolve)); } },
    store: {
      getState: () => ({eventBucketsByStream: {[stream]: { events: retained }}}),
      selectSessionDetail: () => ({ transcriptItems: [{id:'held'}] }),
      replaceThreadOrigins: (id, page) => updates.push([id, page]),
    },
    primary: () => primary, onChange() {}, logger: { warn() {} }, setTimer: (fn, ms) => timers.push({ fn, ms }),
  });
  history.setConnected(true);
  history.focus([stream, 'fixture:agent']);
  assert.deepEqual(calls, [
    { streamId: stream, limit: 64, includeThreadOrigins: true },
    { streamId: 'fixture:agent', limit: 64 },
  ]);
  const evidence = [{ daemon_seq: 100 }];
  requests[0]({ ok: true, complete: true, stream_id: stream, received: 64, nextBeforeDaemonSeq: 37, originEvents: evidence });
  requests[1]({ ok: true, complete: true, received: 0 });
  await flush();
  assert.deepEqual(updates, [[stream, evidence]]);
  retained = Array.from({length:100}, (_, index) => ({daemon_seq:index + 1}));
  history.invalidateOrigins(stream);
  assert.deepEqual(updates.at(-1), [stream,null]);
  await flush();
  assert.deepEqual(calls.at(-1), {streamId:stream, limit:64, includeThreadOrigins:true, originsOnly:true,
    beforeDaemonSeq:101, originRows:retained.slice(-64).map(row=>row.daemon_seq)});
  requests[2]({ ok:true, complete:true, stream_id:stream, nextBeforeDaemonSeq:37, originEvents:evidence });
  await flush();
  assert.deepEqual(calls.at(-1), {streamId:stream, limit:36, beforeDaemonSeq:37, includeThreadOrigins:true,
    originsOnly:true, originRows:retained.slice(0,36).map(row=>row.daemon_seq)});
  const older = [{daemon_seq:1}];
  requests[3]({ ok:true, complete:true, stream_id:stream, exhausted:true, originEvents:older });
  await flush();
  assert.deepEqual(updates.slice(-2), [[stream, evidence], [stream, older]], 'each complete page takes effect independently');
  for (let change = 0; change < 5; change++) history.invalidateOrigins(stream);
  assert.deepEqual(updates.at(-1), [stream,null], 'old labels go at once');
  assert.equal(calls.length, 4, 'a burst of changes waits for one shared refresh');
  assert.equal(timers.length, 0);
  await flush();
  assert.equal(calls.length, 5);
  history.setConnected(false);
  requests[4]({ ok:true, complete:true, stream_id:stream, exhausted:true, originEvents:evidence });
  await flush();
  assert.deepEqual(updates.at(-1), [stream,null], 'late response after loss must not restore metadata');
});

test('a denied thread read fences a pending advisory history page', async () => {
  const stream = 'fixture:assistant', requests = [], updates = [];
  const history = createChatHistory({
    cc: { requestStreamEvents() { return new Promise(resolve => requests.push(resolve)); } },
    store: {
      getState: () => ({eventBucketsByStream:{}}),
      selectSessionDetail: () => ({transcriptItems:[{id:'held',daemonSeq:12}]}),
      replaceThreadOrigins: (_, page) => updates.push(page),
    },
    primary: () => ({stream_id:stream,session_generation:'exact'}), onChange() {},
  });
  history.setConnected(true);
  history.focus([stream]);
  const page = {ok:true,complete:true,stream_id:stream,received:1,exhausted:true,originEvents:[{daemon_seq:11}]};
  requests[0](page);
  await flush();
  history.invalidateOrigins(stream, true);
  await flush();
  assert.deepEqual(updates,[page.originEvents]);
  const threadId = 'thr-' + 'a'.repeat(32);
  history.denyThread(threadId);
  requests[1]({...page,originEvents:[{daemon_seq:12,raw:{thread_origin:{direction:'from',thread_id:threadId}}}]});
  await flush();
  assert.deepEqual(updates,[page.originEvents,null]);
});

test('scoped corrections and merges fence late proof, cover dependent quotes and reject malformed scope', async () => {
  const id = 'fixture:assistant', threadId = 'thr-' + 'a'.repeat(32);
  const items = [{ daemonSeq: 3, threadOrigin: {direction:'for',threadIds:[threadId]} },
    { daemonSeq: 4, threadOrigin: {direction:'from',threadId,parent:{daemonSeq:3}} },
    { daemonSeq: 20, threadOrigin: {direction:'from',threadId:'thr-' + 'b'.repeat(32)} }];
  for (const [notice, expected] of [
    [{affected_seqs:[3]}, {sequences:new Set([3])}], [{affected_thread_id:threadId}, {threadId}],
    [{affected_seqs:[]}, undefined], [{affected_seqs:[3,0]}, undefined], [{affected_seqs:[Number.MAX_SAFE_INTEGER+1]}, undefined],
    [{affected_seqs:[3],affected_thread_id:threadId}, undefined], [{affected_thread_id:'invalid'}, undefined], [{}, undefined],
  ]) {
    const calls = [], pending = [], accepted = [];
    const history = createChatHistory({ primary: () => ({stream_id:id}), onChange() {}, setTimer() {},
      cc: { requestStreamEvents(args) { calls.push(args); return new Promise(resolve => pending.push(resolve)); } },
      store: { selectSessionDetail: () => ({transcriptItems:items}),
        getState: () => ({ eventBucketsByStream:{ [id]: { events:items.map(item=>({daemon_seq:item.daemonSeq})) } } }),
        replaceThreadOrigins: (_, page, scope) => accepted.push({page,scope}) },
    });
    history.focus([id]); history.setConnected(true);
    history.invalidateOrigins(id, false, notice);
    assert.deepEqual(accepted, [{page:null,scope:expected}]);
    await flush();
    assert.deepEqual(calls[1].originRows, expected ? [3,4] : [3,4,20]);
    pending[0]({ok:true,complete:true,stream_id:id,originEvents:[{daemon_seq:4,raw:{thread_origin:{
      direction:'from',thread_id:threadId,parent:{daemon_seq:3}}}}]});
    await flush();
    assert.equal(accepted.length, 1, 'an older page cannot restore the withdrawn proof');
    pending[1]({ok:true,complete:true,stream_id:id,exhausted:true,threadOriginsIncomplete:true,originEvents:[{daemon_seq:4}]});
    await flush();
    assert.equal(accepted.length, 1, 'an interrupted proof cannot restore it either');
  }
});

for (const change of ['rename', 'parent correction']) test('an older paired publication survives a pending ' + change, async () => {
  const id = 'fixture:assistant', thread = 'thr-' + 'a'.repeat(32);
  const older = Promise.withResolvers(), applied = [];
  const post = {stream_id:id, daemon_seq:9, message_id:'publication:9', kind:'ASSIST_TEXT', text:'Notes'};
  const origin = {direction:'from',thread_id:thread,title:'First',parent:{daemon_seq:8}};
  const answer = value => ({ok:true,complete:true,stream_id:id,received:1,exhausted:true,events:[post],
    originEvents:[{...post,raw:{thread_origin:value}}]});
  let count = 0;
  const history = createChatHistory({
    primary:()=>({stream_id:id}), onChange(){}, setTimer(){},
    cc:{async requestStreamEvents(args) {
      if (args.originsOnly) return {ok:true,complete:true,stream_id:id,originEvents:[],exhausted:true};
      if (!args.beforeDaemonSeq) return {ok:true,complete:true,stream_id:id,received:64,nextBeforeDaemonSeq:10,originEvents:[]};
      if (++count === 1) return older.promise;
      return answer({direction:'from',thread_id:thread,title:change === 'rename' ? 'Second' : 'First'});
    }},
    store:{
      getState:()=>({eventBucketsByStream:{[id]:{events:[{daemon_seq:10}]}}}),
      selectSessionDetail:()=>({transcriptItems:[{id:'held',daemonSeq:10}]}),
      applyFrame(frame, proof) {
        if (frame.events.some(event=>event.daemon_seq === 9)) applied.push(proof?.page?.[0]?.raw?.thread_origin);
      },
    },
  });
  history.setConnected(true);
  history.focus([id]);
  await flush();
  const pending = history.loadOlder(id,()=>true);
  await flush();
  assert.equal(count,1);
  history.invalidateOrigins(id, change === 'rename', change === 'rename' ? {} : {affected_seqs:[8]});
  older.resolve(answer(origin));
  await pending;
  assert.deepEqual(applied,[{direction:'from',thread_id:thread,title:change === 'rename' ? 'Second' : 'First'}]);
});

for (const [count, switchReader] of [[1,false], [3,false], [3,true]]) {
  test(`paired replies crossing two notices keep message bodies for their reader (${count}, switch ${switchReader})`, async () => {
    const id = 'fixture:assistant', applied = [], requests = [];
    let reader = 'first';
    const history = createChatHistory({
      primary: () => ({stream_id:id}), onChange() {}, setTimer() {},
      readerCurrent: key => !key || key === reader,
      cc: {async requestStreamEvents(args) {
        if (args.limit !== 1 || args.originsOnly) return {ok:true,complete:true,stream_id:id,exhausted:true,originEvents:[]};
        const pending = Promise.withResolvers();
        requests.push(pending);
        return pending.promise;
      }},
      store: {
        selectSessionDetail: () => ({transcriptItems:[]}),
        getState: () => ({eventBucketsByStream:{[id]:{events:[]}}}),
        applyFrame(frame, proof) { for (const event of frame.events) applied.push([event.text, proof?.page]); },
      },
    });
    history.setConnected(true);
    history.focus([id]);
    await flush();
    const jobs = Array.from({length:count}, () => history.recoverSend(id));
    const answer = seq => {
      const post = {stream_id:id, daemon_seq:seq, message_id:'publication:'+seq, kind:'ASSIST_TEXT', text:'Post '+seq};
      const label = {direction:'from',thread_id:'thr-'+'a'.repeat(32),title:'Superseded'};
      return {ok:true,complete:true,stream_id:id,events:[post],threadOriginNamespace:'first',
        originEvents:[{...post,raw:{thread_origin:label}}]};
    };
    history.invalidateOrigins(id, true);
    for (let i = count; i > 0; i--) requests[i-1].resolve(answer(i));
    await flush();
    assert.equal(requests.length, count * 2);
    if (switchReader) reader = 'second';
    history.invalidateOrigins(id, true);
    for (let i = 1; i <= count; i++) requests[count*2-i].resolve(answer(i));
    await Promise.all(jobs);
    assert.equal(requests.length, count * 2);
    assert.deepEqual(applied, switchReader ? [] : Array.from({length:count}, (_, i) => ['Post '+(i+1), undefined]));
  });
}

test('visible link changes share one read, hidden rows wait for display and list writes cost nothing', async () => {
  const stream = 'fixture:assistant', calls = [], timers = [], changes = [];
  const items = [3, 4, 5].map(daemonSeq => ({ id: String(daemonSeq), daemonSeq, messageId: 'm' + daemonSeq }));
  let visible = [3, 3, 4];
  const history = createChatHistory({
    primary: () => ({stream_id:stream}), onChange() {}, visibleOriginSequences: () => visible,
    setTimer: (fn, ms) => timers.push(ms),
    store: { selectSessionDetail: () => ({transcriptItems:items}),
      getState: () => ({ eventBucketsByStream:{ [stream]: { events:items.map(item=>({daemon_seq:item.daemonSeq})) } } }),
      replaceThreadOrigins: (_, page, scope) => changes.push({page,scope}) },
    cc: { async requestStreamEvents(args) {
      if (args.originsOnly) calls.push(args.originRows);
      return {ok:true,complete:true,stream_id:stream,received:3,exhausted:true,originEvents:[]};
    } },
  });
  history.focus([stream, stream]); history.setConnected(true); await flush();
  history.invalidateOrigins(stream, true, {refresh_only:true, list_only:true});
  history.invalidateOrigins(stream, false, {affected_seqs:[5]});
  await flush();
  assert.deepEqual(calls, [], 'list or off-screen change must not refresh history');
  assert.deepEqual(changes.at(-1).scope.sequences, new Set([5]), 'withdrawal is immediate');
  for (const seq of [3,4,3]) history.invalidateOrigins(stream, false, {affected_seqs:[seq]});
  await flush();
  assert.deepEqual(calls, [[3,4]]);
  visible = [];
  history.invalidateOrigins(stream, true, {});
  await flush();
  assert.equal(calls.length, 1);
  visible = [5]; history.viewportChanged(); await flush(); history.viewportChanged(); await flush();
  assert.deepEqual(calls, [[3,4],[5]]);
  assert.deepEqual(timers, []);
});

test('label pages keep proven duty and quotes, accept changed landings and remove missing evidence', async () => {
  const client = new (require('../main/chat_stream_client').constructor)();
  const stream = 'fixture:assistant', thread = 'thr-' + 'c'.repeat(32), calls = [], accepted = [];
  const duty = {state:'working', revision:2};
  const events = [1,2,3].map(daemon_seq => ({stream_id:stream, daemon_seq, message_id:'m'+daemon_seq,
    kind:daemon_seq === 1 ? 'USER' : 'ASSIST_TEXT', raw:{assistant_composite:true}}));
  const items = events.map(row => ({daemonSeq:row.daemon_seq, messageId:row.message_id, id:row.message_id,
    threadOrigin:row.daemon_seq === 1 ? {direction:'for',threadIds:[thread],duty} :
      {direction:'from',threadId:thread,parent:{streamId:stream,messageId:'m1',daemonSeq:1,preview:'Original'}}}));
  client._sessions = [{stream_id:stream,session_kind:'assistant_composite'}];
  client._capabilities = {thread_labels_v1:true};
  const threads = {[thread]:{title:'Plan'}};
  client.sendCommand = async ({type,rows}) => {
    calls.push(rows);
    if (calls.length === 1) return {type:type+'.ok',threads,next_row:2,rows:{
      1:{message_id:'m1',thread_origin:{direction:'for',thread_ids:[thread],sent_thread_ids:[thread]}}}};
    return {type:type+'.ok',threads,rows:{
      2:{message_id:'m2',thread_origin:{direction:'from',thread_id:thread,handover:true,
        parent:{stream_id:stream,message_id:'m1',daemon_seq:1}}}}};
  };
  const history = createChatHistory({primary:()=>({stream_id:stream}), onChange(){}, visibleOriginSequences:()=>[1,2,3],
    store:{selectSessionDetail:()=>({transcriptItems:items}),getState:()=>({eventBucketsByStream:{[stream]:{events}}}),
      replaceThreadOrigins:(_,page)=>accepted.push(...(page || []))},
    cc:{requestStreamEvents:args=>args.originsOnly ? client.requestStreamEvents(args) :
      {ok:true,complete:true,stream_id:stream,received:3,exhausted:true,originEvents:[]}}});
  try {
    history.focus([stream]); history.setConnected(true); await flush();
    history.invalidateOrigins(stream,true);
    await flush();
    assert.deepEqual(calls, [[1,2,3],[2,3]]);
    const labels = accepted.map(row=>row.raw.thread_origin);
    assert.deepEqual(labels[0].sent_thread_ids,[thread]);
    assert.deepEqual(labels[0].duty,duty);
    assert.equal(labels[1].handover,true);
    assert.equal(labels[1].parent.preview,'Original');
    assert.equal(labels[2].direction,undefined);
    assert.equal(events[0].raw.thread_origin,undefined);
  } finally { client.destroy(); }
});

for (const failure of ['timeout', 'incomplete', 'denied']) {
  test('a queued visible label survives a different read ending in ' + failure, async () => {
    const id = 'fixture:assistant', calls = [], first = Promise.withResolvers();
    let visible = [3,4];
    const history = createChatHistory({ primary:()=>({stream_id:id}), onChange(){}, visibleOriginSequences:()=>visible,
      store:{selectSessionDetail:()=>({transcriptItems:[{id:'a',daemonSeq:3},{id:'b',daemonSeq:4}]})},
      cc:{requestStreamEvents(args) {
        if (args.originsOnly) {
          calls.push(args.originRows);
          if (calls.length === 1) return first.promise;
        }
        return {ok:true,stream_id:id,complete:true,received:2,exhausted:true,originEvents:[]};
      }}});
    history.focus([id]); history.setConnected(true); await flush();
    history.invalidateOrigins(id,false,{affected_seqs:[3]}); await flush();
    history.invalidateOrigins(id,false,{affected_seqs:[4]}); history.viewportChanged(); await flush();
    assert.deepEqual(calls, [[3]]);
    if (failure === 'timeout') first.reject(new Error('timeout'));
    else first.resolve({ok:false,complete:false,threadOriginsDenied:failure === 'denied'});
    await flush(); await flush();
    const denied = failure === 'denied';
    assert.deepEqual(calls, denied ? [[3]] : [[3],[4]], 'drain pending work without retrying the failed row');
    visible = []; history.viewportChanged(); await flush();
    visible = [3,4]; history.viewportChanged(); await flush();
    assert.deepEqual(calls, denied ? [[3]] : [[3],[4],[3]], 'only an authorized redisplay can retry');
  });
}

test('a handover without quote text keeps its exact parent on later label refresh', async () => {
  const stream = 'fixture:assistant', thread = 'thr-' + 'a'.repeat(32);
  const parent = {stream_id:stream, message_id:'source', daemon_seq:1};
  const post = {stream_id:stream, daemon_seq:3, kind:'ASSIST_TEXT', message_id:'answer',
    reply_to_message_id:'source', raw:{assistant_composite:true}};
  const item = {id:'answer', daemonSeq:3, messageId:'answer', threadOrigin:{
    direction:'from', handover:true, threadId:thread, parent:{streamId:stream,messageId:'source',daemonSeq:1}}};
  let refreshed;
  const history = createChatHistory({
    primary:()=>({stream_id:stream}), onChange(){}, visibleOriginSequences:()=>[3],
    store:{selectSessionDetail:()=>({transcriptItems:[item]}),
      getState:()=>({eventBucketsByStream:{[stream]:{events:[post]}}}),
      replaceThreadOrigins:(_,page)=>{ refreshed = page?.[0]?.raw.thread_origin; }},
    cc:{requestStreamEvents:async args=>({ok:true,complete:true,stream_id:stream,received:1,exhausted:true,
      originEvents:args.originsOnly ? [{daemon_seq:3,message_id:'answer',
        raw:{thread_origin:{direction:'from',thread_id:thread,handover:true,parent}}}] : [], labelCount:1})},
  });
  history.focus([stream]); history.setConnected(true); await flush();
  history.invalidateOrigins(stream,true); await flush();
  assert.deepEqual(refreshed.parent, parent, 'absent preview must stay absent, even for a matching prior parent');
});
