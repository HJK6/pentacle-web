'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { mountThreadPanel } = require('../renderer/next/thread_panel');
const { createThreadShellBoundary } = require('../renderer/next/thread_shell_boundary');
const { createThreadOutbox } = require('../renderer/next/thread_outbox');
const { pagePictures, threadDraftKey } = require('../renderer/next/draft_records');
const { createThreadRpc } = require('../server/thread_rpc');
const { unusedKey } = require('../renderer/next/unused_chats');
const { installSharedChatView } = require('./fixtures/shared_chat_view.cjs');
const wire = require('../pentacle-chat-core/tests/fixtures/thread-wire-v1.json');

const id = wire.show.thread_id, ARCHIVE = 'thread_ledger.thread.archive.v1';
const lead = { stream_id: 'fixture:agent', generation: 'one' };
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
let accounts = 0;

// The Web Locks of one browser: shared holders together, an exclusive one alone.
function browserLocks() {
  const held = new Map();
  return { async request(name, options, work) {
    const holders = held.get(name) ?? held.set(name, new Set()).get(name);
    const blocked = () => options.mode === 'shared' ? [...holders].some(item => item.alone) : holders.size > 0;
    if (options.ifAvailable && blocked()) return work(null);
    while (blocked()) await Promise.race([...holders].map(item => item.done));
    let end;
    const holder = { alone: options.mode !== 'shared', done: new Promise(resolve => { end = resolve; }) };
    holders.add(holder);
    try { return await work({ name }); } finally { holders.delete(holder); end(); }
  } };
}

// A browser with one store, and a service with one new chat that this browser started.
async function browser(t, { started = true, locks = browserLocks() } = {}) {
  const namespace = String(++accounts).padStart(64, '0'), data = new Map(), sent = [];
  if (started) data.set(unusedKey(namespace, id), true);
  const service = { state: 'open', revision: 'r1', lead, archive_protocol: 'thread_archive_v1' };
  const answers = [], unsent = new Set();
  const store = { close() {}, transact: async work => work({ keys: async () => [...data.keys()],
    get: async key => data.get(key), put: async (key, value) => data.set(key, value) }) };
  async function page(options = {}) {
    const dom = new JSDOM('<div id="host"></div>', { pretendToBeVisual: true }), env = dom.window, sender = {};
    installSharedChatView(env);
    if (locks) Object.defineProperty(env.navigator, 'locks', { value: locks });
    const rpc = createThreadRpc({ authority: { isCurrent: (who, scope) => who === sender && scope === namespace },
      client: { _ws: {}, _socketGeneration: 1, async sendCommand(frame, _type, { requestId }) {
        sent.push(frame);
        const answer = answers.shift();
        if (answer) throw { type: ARCHIVE + '.error', request_id: requestId, error_code: answer };
        service.state = 'finished';
        return { type: ARCHIVE + '.ok', thread_id: id, request_id: requestId };
      } } });
    const cc = { async threadScopeGet() { return { namespace, connectionGeneration: '1' }; },
      async threadList() { return { ...wire.list, threads: service.state === 'open' ? wire.list.threads : [] }; },
      async threadShow() { return { ...wire.show, ...service }; },
      async threadTimeline() { return wire.timeline; },
      threadChange: (scope, frame) => rpc.change({ sender }, scope, frame) };
    const host = env.document.querySelector('#host');
    const panel = await mountThreadPanel(host, { cc, env, boundary: createThreadShellBoundary({ readScope: cc.threadScopeGet }),
      openStore: async () => store, threadDrafts: { take: () => [], sending: () => null, unsent: () => [],
        waiting: (_scope, thread, stream) => unsent.has(thread) || unsent.has(stream) }, ...options });
    let open = true;
    const close = async () => { if (open) { open = false; await panel.destroy(); await settle(); env.close(); } };
    t.after(close);
    await settle();
    return { env, host, close, listed: () => !!host.querySelector('[aria-label="Open Existing"]'),
      async open() { host.querySelector('[aria-label="Open Existing"]').click(); await settle(); },
      async back() { host.querySelector('.threads-back').click(); await settle(); } };
  }
  return { page, sent, service, answers, unsent, namespace, unused: () => data.get(unusedKey(namespace, id)),
    box: createThreadOutbox({ store, scope: namespace, clientId: 'web-profile' }) };
}

for (const way of ['back', 'close']) test(`an unused new thread is taken back after ${way}`, async t => {
  const b = await browser(t), page = await b.page({ initialThreadId: id });
  assert.deepEqual(b.sent, []);
  await page[way]();
  assert.equal(b.sent.length, 1);
  const { request_id, ...frame } = b.sent[0];
  assert.ok(request_id);
  assert.deepEqual(frame, { type: ARCHIVE, thread_id: id, expected_revision: 'r1', expected_lead: lead, only_empty: true });
  assert.equal(b.unused(), null);
  if (way === 'back') assert.equal(page.listed(), false);
});

for (const kind of ['words in the chat', 'words in the thread', 'a picture', 'something the page still holds'])
  test(`${kind} keep a new thread until they are gone`, async t => {
    const b = await browser(t), place = kind === 'words in the thread' ? id : threadDraftKey(id);
    const page = await b.page({ initialThreadId: id });
    const pictures = pagePictures(page.env, b.namespace, place);
    if (kind.startsWith('words')) await b.box.saveDraft(place, 'Not sent yet');
    else if (kind === 'a picture') pictures.adopt([{ id: 'one', name: 'photo.png' }]);
    else b.unsent.add(lead.stream_id);
    await page.back();
    assert.deepEqual(b.sent, []);
    assert.equal(page.listed(), true);
    await page.open();
    if (kind.startsWith('words')) await b.box.saveDraft(place, ''); else { pictures.drop(pictures.items); b.unsent.clear(); }
    await page.back();
    assert.equal(b.sent.length, 1);
  });

test('a new thread that is opened again while the page still looks stays', async t => {
  const plain = browserLocks(); let go;
  const looked = new Promise(resolve => { go = resolve; });
  const locks = { request: (name, options, work) => plain.request(name, options,
    options.ifAvailable ? async lock => { await looked; return work(lock); } : work) };
  const b = await browser(t, { locks }), page = await b.page({ initialThreadId: id });
  await page.back(); await page.open();
  go(); await settle();
  assert.deepEqual(b.sent, []);
  await page.back();
  assert.equal(b.sent.length, 1);
});

test('a thread that another page of this browser shows stays', async t => {
  const b = await browser(t), first = await b.page({ initialThreadId: id }), second = await b.page();
  assert.deepEqual(b.sent, [], 'the list of the second page does not take it');
  await second.open(); await second.back();
  assert.deepEqual(b.sent, []);
  await first.back();
  assert.equal(b.sent.length, 1);
});

test('what a closed page left behind goes when the list opens, never words', async t => {
  const b = await browser(t);
  await b.box.saveDraft(threadDraftKey(id), 'Written before the crash');
  const page = await b.page();
  assert.deepEqual(b.sent, []);
  assert.equal(page.listed(), true);
  await page.close();
  await b.box.saveDraft(threadDraftKey(id), '');
  await b.page();
  assert.equal(b.sent.length, 1);
});

test('a used thread is asked for once, any other refusal is asked again later, and nothing is said', async t => {
  const b = await browser(t), page = await b.page({ initialThreadId: id });
  for (const answer of ['thread_revision_conflict', 'thread_archive_request_invalid', 'thread_chat_used']) {
    b.answers.push(answer);
    const before = b.sent.length;
    await page.back();
    assert.equal(b.sent.length, before + 1, answer);
    assert.equal(b.unused(), answer === 'thread_chat_used' ? null : true);
    assert.equal(page.host.querySelector('.thread-notice'), null);
    assert.equal(page.listed(), true);
    await page.open();
  }
  await page.back();
  assert.equal(b.sent.length, 3);
});

test('a thread that another device started, and a browser without locks, ask for nothing', async t => {
  for (const options of [{ started: false }, { locks: null }]) {
    const b = await browser(t, options), page = await b.page({ initialThreadId: id });
    await page.back(); await page.close();
    assert.deepEqual(b.sent, []);
  }
});
