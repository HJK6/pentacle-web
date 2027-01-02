'use strict';

// Comment mode in Design on Web (spec_pentacle__design_review_anchored_comments_2026_12, Target State 2):
// the comment module from the daemon's own replies, the per-review store, placing a pin through the canvas
// at any zoom and pan, the panel's draft rules, and the answer bar's count.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { createDesignViewer } = require('../renderer/next/design_viewer');
const { createQuestions } = require('../renderer/next/questions');
const { createDraft, feedbackText, groupComments, pinNumber, statusLine, total } = require('../renderer/next/design_comments');
const { createDesignComments } = require('../renderer/next/design_comment_store');

const FIXTURE = JSON.parse(fs.readFileSync(path.join(require('./daemon-fixtures.cjs'), 'design_comments_v1.json'), 'utf8'));
const step = name => FIXTURE.steps.find(entry => entry.name === name).reply;
const flush = async (n = 8) => { for (let i = 0; i < n; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const REV = 'c'.repeat(64);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

// ---------------------------------------------------------------- the comment module, from the daemon's replies
test('the daemon\'s list groups as pins in number order, then the whole design, with counts and the status line', () => {
  const groups = groupComments(step('list').comments);
  assert.deepEqual(groups.map(group => [group.key, group.number, group.comments.length]),
    [['pin-1', 1, 2], ['pin-2', 2, 1], ['pin-3', 3, 1], ['whole', null, 1]]);
  assert.deepEqual(groups.slice(0, 3).map(group => [group.view_id, group.x, group.y, group.title, group.anchored]),
    [['overview', 0.62, 0.18, 'Overview', true], ['overview', 0.25, 0.7, 'Overview', true], ['detail', 0.5, 0.5, 'Project detail', true]]);
  assert.equal(total(groups), 5);
  assert.equal(statusLine(groups), '3 pins · Whole design');
  assert.equal(statusLine([]), '');
});

test('a whole-design comment made before a later pin still lists after it; resolved comments stay listed and counted', () => {
  const list = step('list').comments;
  const [first, , , third] = list.filter(comment => comment.block_id.startsWith('pin-'));
  const whole = list.find(comment => comment.block_id === 'whole');
  // The order the daemon made them in: pin 1, the whole design, then pin 3.
  const groups = groupComments([first, { ...whole, created_at: '2026-12-23T10:00:00.500000Z' }, third]);
  assert.deepEqual(groups.map(group => group.key), ['pin-1', 'pin-3', 'whole']);
  // After the asking seat resolves one, it is still listed and counted.
  const later = step('list-after-answer').comments;
  assert.equal(later.filter(comment => comment.resolved).length, 1);
  assert.equal(total(groupComments(later)), later.length);
  assert.equal(groupComments(later)[0].comments.some(comment => comment.resolved), true);
});

test('a pin on a screen this client cannot draw is unanchored and keeps its saved screen title', () => {
  const groups = groupComments(step('list').comments, view => view !== 'detail');
  const third = groups.find(group => group.key === 'pin-3');
  assert.equal(third.anchored, false);
  assert.equal(third.title, 'Project detail');
  assert.equal(statusLine(groups), '3 pins · Whole design');
});

test('numbers come from the pin ids, never from the order comments arrive in; other ids are not pins', () => {
  const comments = step('list').comments;
  assert.deepEqual(groupComments([...comments].reverse()).map(group => group.key), ['pin-1', 'pin-2', 'pin-3', 'whole']);
  for (const id of ['pin-0', 'pin-01', 'pin-1000', 'pin-', 'new', 'whole', 7, null]) assert.equal(pinNumber(id), null, String(id));
  assert.equal(pinNumber('pin-999'), 999);
  const stray = { ...comments[0], block_id: 'pin-01' };
  assert.equal(total(groupComments([stray])), 0);
  // A whole-design row is only section design, block whole.
  assert.equal(groupComments([{ ...comments[0], block_id: 'whole' }]).length, 0);
});

test('one draft: text or an edit blocks, whitespace does not; placeholders; the answer words', () => {
  const draft = createDraft();
  assert.equal(draft.blocks(), false);
  assert.equal(draft.placeholder(false), 'Add a comment');
  assert.equal(draft.placeholder(true), 'Add another comment');
  draft.set('   ');
  assert.equal(draft.blocks(), false);
  draft.set('Move it');
  assert.equal(draft.blocks(), true);
  draft.clear();
  draft.edit({ comment_id: 'c1', body: 'Old words' });
  assert.equal(draft.text, 'Old words');
  assert.equal(draft.placeholder(true), 'Edit comment');
  draft.set('');
  assert.equal(draft.blocks(), true, 'an edit in progress blocks even when emptied');
  draft.clear();
  assert.equal(draft.blocks(), false);
  assert.equal(feedbackText(1), '1 comment');
  assert.equal(feedbackText(4), '4 comments');
  assert.equal(FIXTURE.answer_sent.custom_text, feedbackText(4));
});

// ---------------------------------------------------------------- a daemon for the store and the viewer
// The comment verbs as the daemon answers them: the next pin number, the anchor copied on append, the proof
// object in every list reply. `hold` keeps writes in flight; `refuse` makes the next write fail.
function daemon(reviews = { q1: { revision_id: REV } }) {
  const stores = new Map(Object.entries(reviews).map(([id, spec]) => ['design-review-' + id,
    { id, revision_id: spec.revision_id, open: spec.open ?? true, proof: spec.proof ?? true, pins: 0, comments: [] }]));
  // `lose` lands the next add and loses its reply; `listHold` holds every list until it resolves.
  const state = { log: [], hold: null, refuse: null, seq: 0, listFails: 0, lose: false, listHold: null, receipts: new Map() };
  const find = asset_id => stores.get(asset_id);
  async function gate() {
    if (state.hold) await state.hold.promise;
    const refusal = state.refuse;
    state.refuse = null;
    return refusal;
  }
  const cc = {
    async assetCommentsList(args) {
      state.log.push(['list', args]);
      // The daemon answers from what it holds when the read arrives, however late the reply comes back.
      const store = find(args.asset_id);
      const held = store && structuredClone(store.comments);
      if (state.listHold) await state.listHold.promise;
      if (state.listFails) { state.listFails -= 1; return { ok: false, error_code: 'server_overloaded' }; }
      if (!store) return { ok: false, error_code: 'asset_not_found' };
      return {
        ok: true, type: 'asset.comments.list.ok', asset_id: args.asset_id, comments: held,
        ...(store.proof ? { design_review: { schema_version: 1, question_id: store.id, revision_id: store.revision_id, open: store.open } } : {}),
      };
    },
    async assetCommentAdd(args) {
      state.log.push(['add', args]);
      const refused = await gate();
      if (refused) throw refused;
      const store = find(args.asset_id);
      if (!store.open) throw { error_code: 'design_review_closed' };
      // As the daemon does: a client_ref already used replays its first comment, even after a delete.
      const receipt = args.client_ref && state.receipts.get(args.asset_id + '\0' + args.client_ref);
      if (receipt) return { ok: true, comment: structuredClone(receipt) };
      let row;
      if (args.block_id === 'new') {
        store.pins += 1;
        row = { section_id: args.anchor.view_id, block_id: 'pin-' + store.pins, excerpt: args.anchor.view_id, anchor: args.anchor };
      } else if (args.block_id === 'whole') {
        row = { section_id: 'design', block_id: 'whole', excerpt: 'Whole design' };
      } else {
        const first = store.comments.find(comment => comment.block_id === args.block_id);
        if (!first) throw { error_code: 'design_pin_gone' };
        row = { section_id: first.section_id, block_id: first.block_id, excerpt: first.excerpt, anchor: first.anchor };
      }
      const comment = { comment_id: 'c' + ++state.seq, asset_id: args.asset_id, body: args.body, author: 'operator', ...row };
      store.comments.push(comment);
      if (args.client_ref) state.receipts.set(args.asset_id + '\0' + args.client_ref, structuredClone(comment));
      if (state.lose) { state.lose = false; throw { type: 'asset.error', error: 'timed_out' }; }
      return { ok: true, comment };
    },
    async assetCommentEdit(args) {
      state.log.push(['edit', args]);
      const refused = await gate();
      if (refused) throw refused;
      const comment = find(args.asset_id).comments.find(row => row.comment_id === args.comment_id);
      comment.body = args.body;
      return { ok: true, comment };
    },
    async assetCommentDelete(args) {
      state.log.push(['delete', args]);
      const refused = await gate();
      if (refused) throw refused;
      const store = find(args.asset_id);
      const comment = store.comments.find(row => row.comment_id === args.comment_id);
      store.comments = store.comments.filter(row => row !== comment);
      return { ok: true, comment };
    },
  };
  return { cc, state, store: id => stores.get('design-review-' + id), writes: () => state.log.filter(([name]) => name !== 'list') };
}

// ---------------------------------------------------------------- the store
test('Comment is offered only with the proof for this question and revision; any error or an older daemon leaves it off', async () => {
  const backend = daemon({ q1: { revision_id: REV }, old: { revision_id: REV, proof: false }, moved: { revision_id: 'd'.repeat(64) } });
  const store = createDesignComments({ cc: backend.cc });
  const proven = store.for({ id: 'q1', revision_id: REV });
  const older = store.for({ id: 'old', revision_id: REV });
  const mismatched = store.for({ id: 'moved', revision_id: REV });
  const missing = store.for({ id: 'gone', revision_id: REV });
  await flush();
  assert.equal(proven.ready(), true);
  assert.equal(proven.open(), true);
  assert.equal(proven.assetId, 'design-review-q1');
  for (const handle of [older, mismatched, missing]) assert.equal(handle.ready(), false, handle.id);
  backend.state.listFails = 1;
  const failing = store.for({ id: 'q1', revision_id: 'e'.repeat(64) });
  await flush();
  assert.equal(failing.ready(), false);
  const thrown = createDesignComments({ cc: { assetCommentsList: async () => { throw { error_code: 'asset_unauthorized' }; } } }).for({ id: 'q1', revision_id: REV });
  await flush();
  assert.equal(thrown.ready(), false);
  assert.equal(store.for({ id: 'q1' }), null, 'no revision, no store');
});

test('the store reads the fixture\'s own list reply as proof, and a closed review is read but not open', async () => {
  const reply = step('list-after-answer');
  const handle = createDesignComments({ cc: { assetCommentsList: async () => ({ ok: true, ...reply }) } })
    .for({ id: FIXTURE.question_id, revision_id: FIXTURE.revision_id });
  await flush();
  assert.equal(handle.state(), 'ready');
  assert.equal(handle.open(), false);
  assert.equal(handle.ready(), false, 'a closed review offers no Comment');
  assert.equal(handle.comments().length, 5);
});

test('a write in flight holds saving; writes run one at a time; a refusal is a plain sentence and closes on design_review_closed', async () => {
  const backend = daemon();
  const handle = createDesignComments({ cc: backend.cc }).for({ id: 'q1', revision_id: REV });
  await flush();
  backend.state.hold = deferred();
  const first = handle.addWhole('First', 'ref-1');
  const second = handle.addWhole('Second', 'ref-2');
  await flush();
  assert.equal(handle.saving(), true);
  assert.equal(backend.writes().length, 1, 'the second write waits for the first');
  backend.state.hold.resolve();
  backend.state.hold = null;
  assert.equal((await first).comment.body, 'First');
  assert.equal((await second).comment.body, 'Second');
  await flush();
  assert.equal(handle.saving(), false);
  assert.deepEqual(backend.writes().map(([, args]) => args.client_ref), ['ref-1', 'ref-2']);
  backend.state.refuse = { error_code: 'design_view_unknown' };
  assert.deepEqual(await handle.addPin({ v: 1, view_id: 'nowhere', x: 0.5, y: 0.5 }, 'Lost', 'ref-3'), { comment: null, code: 'design_view_unknown' });
  assert.equal(handle.error(), 'No longer here.');
  backend.state.refuse = { error_code: 'something_else' };
  assert.deepEqual(await handle.addWhole('Again', 'ref-4'), { comment: null, code: 'something_else' });
  assert.equal(handle.error(), 'Not saved.');
  backend.store('q1').open = false;
  assert.equal((await handle.addWhole('Late', 'ref-5')).comment, null);
  assert.equal(handle.error(), 'Not saved. Review closed.');
  assert.equal(handle.open(), false);
  assert.equal(handle.comments().length, 2);
});

test('design_review.update reads only that review again; a reconnect reads every review; a second review never shows the first one\'s comments', async () => {
  const backend = daemon({ q1: { revision_id: REV }, q2: { revision_id: REV } });
  const store = createDesignComments({ cc: backend.cc });
  const one = store.for({ id: 'q1', revision_id: REV }), two = store.for({ id: 'q2', revision_id: REV });
  await flush();
  await one.addWhole('Only on one', 'r1');
  assert.equal(two.comments().length, 0);
  assert.notEqual(store.for({ id: 'q1', revision_id: 'f'.repeat(64) }).assetId, undefined);
  assert.equal(store.for({ id: 'q1', revision_id: 'f'.repeat(64) }).comments().length, 0, 'another revision is another store');
  backend.store('q2').comments.push({ comment_id: 'x1', section_id: 'design', block_id: 'whole', body: 'From the phone' });
  const reads = () => backend.state.log.filter(([name, args]) => name === 'list' && args.asset_id === 'design-review-q2').length;
  const before = reads();
  store.frame({ type: 'design_review.update', asset_id: 'design-review-q1', question_id: 'q1' });
  store.frame({ type: 'asset.update', asset_id: 'design-review-q2' });
  await flush();
  assert.equal(reads(), before, 'neither another review\'s frame nor asset.update reads it');
  store.frame(FIXTURE.update_frame);
  store.frame({ type: 'design_review.update', asset_id: 'design-review-q2', question_id: 'q2' });
  await flush();
  assert.equal(two.comments()[0].body, 'From the phone');
  assert.equal(one.comments().length, 1);
  backend.store('q1').comments.push({ comment_id: 'x2', section_id: 'design', block_id: 'whole', body: 'Offline edit' });
  store.frame({ type: '__reconnect' });
  await flush();
  assert.equal(one.comments().length, 2);
});

test('Comment needs the latest proof: a failed, mismatched, missing or closed read drops what was shown; a good one brings it back', async () => {
  const backend = daemon();
  const handle = createDesignComments({ cc: backend.cc }).for({ id: 'q1', revision_id: REV });
  await flush();
  await handle.addWhole('Seen', 'r1');
  assert.equal(handle.comments().length, 1);
  const dropped = why => {
    assert.equal(handle.ready(), false, why);
    assert.deepEqual(handle.comments(), [], why + ': nothing stale stays');
  };
  backend.state.listFails = 1;
  await handle.reload();
  dropped('a failed read');
  await handle.reload();
  assert.equal(handle.ready(), true);
  assert.equal(handle.comments().length, 1);
  backend.store('q1').revision_id = 'd'.repeat(64);
  await handle.reload();
  dropped('a proof of another revision');
  backend.store('q1').revision_id = REV;
  backend.store('q1').proof = false;
  await handle.reload();
  dropped('a reply without the proof');
  backend.store('q1').proof = true;
  backend.store('q1').open = false;
  await handle.reload();
  assert.equal(handle.ready(), false, 'a closed proof');
  assert.equal(handle.open(), false);
  assert.equal(handle.comments().length, 1, 'a closed review is still read');
});

test('a read already on its way when a save lands never stands for the list after it; a failed read after a save holds Send and Approve until one shows it', async () => {
  const backend = daemon();
  const handle = createDesignComments({ cc: backend.cc, retryMs: 1 }).for({ id: 'q1', revision_id: REV });
  await flush();
  const before = deferred();
  backend.state.listHold = before;
  const stale = handle.reload();
  await flush();
  const saved = handle.addWhole('After', 'r1');
  await flush();
  const after = deferred();
  backend.state.listHold = after;
  before.resolve();
  await stale;
  await flush();
  assert.deepEqual(handle.comments(), [], 'the older read shows what it read');
  assert.equal(handle.saving(), true, 'and is not taken as the list after the save');
  backend.state.listHold = null;
  after.resolve();
  assert.equal((await saved).comment.body, 'After');
  await flush();
  assert.equal(handle.saving(), false);
  assert.deepEqual(handle.comments().map(note => note.body), ['After']);

  backend.state.listFails = 1;
  const second = handle.addWhole('Second', 'r2');
  await second;
  assert.equal(handle.ready(), false, 'the failed read drops Comment');
  assert.equal(handle.saving(), true, 'Send and Approve wait for a read that shows the save');
  await new Promise(resolve => setTimeout(resolve, 20));
  await flush();
  assert.equal(handle.ready(), true, 'the read is tried again on its own');
  assert.equal(handle.saving(), false);
  assert.deepEqual(handle.comments().map(note => note.body), ['After', 'Second']);
});

// ---------------------------------------------------------------- the viewer, with the real Questions card
function board({ count = 3, changed_at = '2026-12-17T08:00:00Z' } = {}) {
  const nodes = [];
  for (let i = 0; i < count; i += 1) nodes.push({ type: 'screen', view: 's' + i, title: 'Screen ' + i, x: i * 1200, y: 0, w: 1000, h: 700 });
  const views = nodes.map(node => ({ id: node.view, title: node.title, screenshots: [{ path: 'screenshots/' + node.view + '.png' }] }));
  return { nodes, views, changed_at };
}

function catalog(item = board(), revision = REV) {
  return {
    schema: 'design-catalog.v1',
    projects: [{ id: 'delivery', title: 'Delivery', revision_id: revision, manifest: { views: item.views },
      designs: [{ id: 'big', title: 'Big board', changed_at: item.changed_at, nodes: item.nodes }] }],
  };
}

function reviewNotice(id, ids, { revision_id = REV } = {}) {
  return {
    notification_id: 'notice-' + id, producer: 'agent_question.v1', state: 'open', severity: 'info', created_at: '2026-12-17T09:00:00Z',
    title: 'Review ' + id, body: 'Approve these screens.', actions: [{ kind: 'yes_no' }],
    question: {
      question_id: id, producer_stream_id: 'fixture:v2-lead', response_mode: 'single_choice', state: 'open', answer: null,
      snoozed_until: null, allow_custom: true, options: [{ label: 'Approve all ' + ids.length + ' screens', value: 'approve' }],
      card: {
        v: 1, kind: 'review',
        design: {
          project_id: 'delivery', design_id: 'big', revision_id, label: 'revision 3', current: true,
          screens: ids.map(view => ({ view_id: view, title: 'Screen ' + view.slice(1), blob: { sha: '2'.repeat(64), mime: 'image/png', bytes: 1 }, w: 1000, h: 700 })),
        },
      },
    },
  };
}

// Layout jsdom does not do: a screen's hit area sits where the camera puts it, from the world's transform and
// the screen's board rectangle, inside a viewport at the page's top left.
function dom(width) {
  const page = new JSDOM('<!doctype html><html><body><main id="app"></main><div id="card"></div></body></html>', { url: 'http://example.test/next/design' });
  const { window } = page;
  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => width });
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => width },
    clientHeight: { configurable: true, get: () => 800 },
  });
  const proto = window.HTMLElement.prototype;
  proto.setPointerCapture = function () { this.__captured = true; };
  proto.hasPointerCapture = function () { return !!this.__captured; };
  proto.releasePointerCapture = function () { this.__captured = false; };
  const plain = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function () {
    if (!this.classList.contains('design-screen-hit')) return plain.call(this);
    const area = this.closest('.design-screen'), world = this.closest('.design-world');
    const [, x, y, z] = /translate\(([-\d.e]+)px,\s*([-\d.e]+)px\) scale\(([-\d.e]+)\)/.exec(world.style.transform).map(Number);
    const px = name => parseFloat(area.style[name]);
    const left = x + px('left') * z, top = y + px('top') * z, w = px('width') * z, h = px('height') * z;
    return { left, top, width: w, height: h, right: left + w, bottom: top + h, x: left, y: top };
  };
  return window;
}

// The receipt's timing is the card's own suite's; here it outlasts every step.
function workspace(t, notifications, { width = 1440, backend = daemon(), embedded = false, comments = true } = {}) {
  const window = dom(width);
  const { document } = window;
  // jsdom loads no pictures: each full recorded picture loads, fails or is held as `pictures.mode` says.
  const pictures = { mode: 'load', held: [] };
  new window.MutationObserver(records => {
    for (const record of records) for (const added of record.addedNodes) {
      const images = added.matches?.('img.design-still-full') ? [added] : [...(added.querySelectorAll?.('img.design-still-full') ?? [])];
      for (const image of images) setImmediate(() => {
        if (pictures.mode === 'hold') pictures.held.push(image);
        else image.dispatchEvent(new window.Event(pictures.mode));
      });
    }
  }).observe(document.body, { childList: true, subtree: true });
  let closes = 0;
  const resolves = [];
  let control = null, view = null, shown = null;
  const root = document.getElementById('app');
  const queue = [];
  const fetch = async url => {
    if (url !== '/api/designs') return Response.json({ document: '<p>Live</p>' });
    return queue.shift() ?? new Response(null, { status: 304 });
  };
  const bridge = {
    open: (target, context) => { shown = target; void view.open(target, context); },
    showing: () => { const owner = view.owner(); return shown && (owner ? { ...shown, owner } : shown); },
    close: () => { shown = null; view.close(); },
  };
  control = createQuestions({
    document, notifications, receiptMs: 60_000, storage: null, sessions: [], design: bridge,
    dictation: { supported: () => false, cancel: async () => {} },
    cc: { ...backend.cc, notificationResolve: async (...args) => { resolves.push(args); return { ok: true }; }, chatFetchBlob: async () => ({ ok: true, content_b64: 'AAAA' }) },
  });
  control.mountCard(document.getElementById('card'), {});
  const reviews = {
    list: () => control.designReviews(),
    subscribe: listener => control.subscribe(() => listener()),
    picture: (blob, title, className) => control.picture(blob, title, className),
    mountBar: (host, id, handlers) => control.mountDesignAnswer(host, id, handlers),
    openQuestion: id => control.showQuestion(id),
    ...(comments ? { comments: review => control.designComments(review) } : {}),
  };
  view = createDesignViewer(root, { fetch, embedded, reviews, onClose: () => { closes += 1; },
    onNavigate: target => { shown = target && { ...target }; if (shown) delete shown.owner; } });
  t.after(() => { view.close(); control.dispose(); window.close(); });
  const $ = selector => root.querySelector(selector);
  const $$ = selector => [...root.querySelectorAll(selector)];
  const ui = {
    window, document, root, view, control, backend, resolves, pictures, $, $$, closes: () => closes,
    respond: (body = catalog()) => queue.push(Response.json(body, { headers: { ETag: '"1"' } })),
    async open(ids = ['s0', 's1', 's2']) { ui.respond(); await view.open({ project_id: 'delivery', design_id: 'big', view_ids: ids }); await flush(16); },
    bar: selector => $('.design-answer ' + selector),
    mode: name => $$('.design-comment-mode').find(button => button.textContent === name),
    hit: id => $(`.design-screen-hit[data-value="${id}"]`),
    current: () => view.snapshot?.()?.current ?? $('.design-screen.is-current')?.dataset.view,
    field: () => $('.design-comments-field'),
    groups: () => $$('.design-comments-group').map(group => group.querySelector('.design-comments-head').textContent),
    pins: () => $$('.design-pin').map(pin => [pin.textContent, pin.closest('.design-screen').dataset.view, pin.style.left, pin.style.top]),
    async comment() { ui.mode('Comment').click(); await flush(); },
    // A click on the current screen at a point of the page.
    async clickAt(id, clientX, clientY) {
      ui.hit(id).dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX, clientY }));
      await flush();
    },
    // A click at a fraction of the screen as it sits on the page now.
    async place(id, fx, fy) {
      const rect = ui.hit(id).getBoundingClientRect();
      await ui.clickAt(id, rect.left + fx * rect.width, rect.top + fy * rect.height);
    },
    type(value) {
      const box = ui.field();
      box.value = value;
      box.dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    async key(key, extra = {}) {
      ui.field().dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
      await flush();
    },
    pointer(type, x, y, target = $('.design-stage')) {
      const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
      target.dispatchEvent(event);
    },
  };
  return ui;
}

async function current(ui, id) {
  ui.hit(id).click();
  await flush();
  assert.equal(ui.$('.design-screen.is-current')?.dataset.view, id);
}

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test('without the proof the board is today\'s: no switch, no panel, Give feedback writes; the embedded page never asks', async t => {
  const older = workspace(t, [reviewNotice('q1', ['s0', 's1'])], { backend: daemon({ q1: { revision_id: REV, proof: false } }) });
  await older.open(['s0', 's1']);
  assert.equal(older.$('.design-answer').hidden, false);
  assert.ok(older.$('.design-comment-switch').hidden, 'the switch stays hidden without the proof');
  assert.equal(older.$('.design-comments').hidden, true);
  older.bar('.design-answer-rest .design-answer-button').click();
  await flush();
  assert.equal(older.bar('.design-answer-write').hidden, false, 'Give feedback opens today\'s box');

  const moved = workspace(t, [reviewNotice('q1', ['s0', 's1'], { revision_id: 'd'.repeat(64) })]);
  await moved.open(['s0', 's1']);
  assert.equal(moved.$('.design-comment-switch'), null, 'a review of another revision gets no Comment mode');
  assert.equal(moved.backend.state.log.length, 0);

  const embedded = workspace(t, [reviewNotice('q1', ['s0', 's1'])], { embedded: true });
  await embedded.open(['s0', 's1']);
  assert.equal(embedded.$('.design-comment-switch'), null);
  assert.equal(embedded.$('.design-comments'), null);
  assert.equal(embedded.backend.state.log.length, 0, 'the embedded page reads no comments');
});

test('Comment: a click places pin 1 at the point clicked, the field takes the focus, Enter saves it with its anchor', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  assert.equal(ui.mode('Preview').getAttribute('aria-pressed'), 'true', 'it opens in Preview');
  await current(ui, 's0');
  await ui.comment();
  assert.ok(ui.$('.design-canvas, .design-stage').closest('.is-annotating') || ui.$('.is-annotating'), 'the canvas is annotating');
  assert.equal(ui.$('.design-comments').hidden, false);
  assert.equal(ui.$('.design-comments-empty').textContent, 'Click the screen to place a pin.');
  await ui.place('s0', 0.25, 0.75);
  assert.deepEqual(ui.pins(), [['+', 's0', '25%', '75%']]);
  assert.equal(ui.document.activeElement, ui.field());
  assert.equal(ui.field().placeholder, 'Add a comment');
  ui.type('Make this bigger');
  await ui.key('Enter');
  await flush();
  const [[, added]] = ui.backend.writes();
  assert.equal(added.asset_id, 'design-review-q1');
  assert.equal(added.block_id, 'new');
  assert.deepEqual(added.anchor, { v: 1, view_id: 's0', x: 0.25, y: 0.75 });
  assert.equal(added.body, 'Make this bigger');
  assert.equal(typeof added.client_ref, 'string');
  assert.ok(added.client_ref.length > 0 && added.client_ref.length <= 64);
  assert.deepEqual(ui.pins(), [['1', 's0', '25%', '75%']]);
  assert.deepEqual(ui.groups(), ['1Pin 1Screen 0']);
  assert.equal(ui.field().placeholder, 'Add another comment');
  assert.equal(ui.$('.design-comments-count').textContent, '1');
});

test('click to coordinates at several zooms and pans; a drag that pans places nothing', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  const stage = ui.$('.design-stage');
  const zooms = [];
  for (const [action, fx, fy] of [['none', 0.1, 0.2], ['zoom', 0.5, 0.5], ['pan', 0.9, 0.05], ['zoom-out', 0, 1]]) {
    if (action === 'zoom') ui.view.handleKey(new ui.window.KeyboardEvent('keydown', { key: '+' }));
    if (action === 'zoom-out') { stage.dispatchEvent(new ui.window.WheelEvent('wheel', { deltaY: 300, clientX: 200, clientY: 200, bubbles: true, cancelable: true })); }
    if (action === 'pan') {
      ui.pointer('pointerdown', 300, 300);
      ui.pointer('pointermove', 340, 270);
      ui.pointer('pointerup', 340, 270);
      // The click that ends a pan places nothing.
      await ui.clickAt('s0', 340, 270);
      assert.equal(ui.pins().length, 0, 'a pan places no pin');
    }
    await flush();
    zooms.push(ui.$('.design-world').style.transform);
    await ui.place('s0', fx, fy);
    const anchor = ui.pins()[0];
    close(parseFloat(anchor[2]) / 100, fx);
    close(parseFloat(anchor[3]) / 100, fy);
    await ui.key('Escape');
    assert.equal(ui.pins().length, 0, 'Escape cancels the new pin');
  }
  assert.equal(new Set(zooms).size, zooms.length, 'every place was made with the camera somewhere else: ' + zooms.join(' | '));
  assert.equal(ui.backend.writes().length, 0);
});

test('a click outside the screen is held to its edge; a click on another screen selects it and places nothing', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  const rect = ui.hit('s0').getBoundingClientRect();
  await ui.clickAt('s0', rect.left - 40, rect.bottom + 40);
  assert.deepEqual(ui.pins().map(pin => pin.slice(2)), [['0%', '100%']]);
  await ui.key('Escape');
  ui.hit('s1').click();
  await flush();
  assert.equal(ui.$('.design-screen.is-current').dataset.view, 's1');
  assert.equal(ui.pins().length, 0);
});

test('a draft blocks every other action and takes the focus back; the bar hides while it exists; Escape cancels it', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  await ui.place('s0', 0.5, 0.5);
  ui.type('Half a thought');
  await flush();
  assert.ok(ui.$('.design-answer').classList.contains('is-drafting'), 'the bar hides');
  ui.$('.design-stage').focus();
  ui.hit('s1').click();
  await flush();
  assert.equal(ui.$('.design-screen.is-current').dataset.view, 's0', 'another screen is not selected');
  assert.equal(ui.document.activeElement, ui.field());
  assert.equal(ui.view.handleKey(new ui.window.KeyboardEvent('keydown', { key: 'ArrowRight' })), true);
  assert.equal(ui.$('.design-screen.is-current').dataset.view, 's0', 'the arrows do not step');
  ui.mode('Preview').click();
  ui.$('.design-comments-whole').click();
  await ui.place('s0', 0.1, 0.1);
  await flush();
  assert.equal(ui.mode('Comment').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.field().value, 'Half a thought');
  assert.deepEqual(ui.pins(), [['+', 's0', '50%', '50%']]);
  await ui.key('Enter', { shiftKey: true });
  assert.equal(ui.backend.writes().length, 0, 'Shift+Enter is a new line, not a save');
  await ui.key('Escape');
  assert.equal(ui.pins().length, 0);
  assert.equal(ui.$('.design-answer').classList.contains('is-drafting'), false);
  assert.equal(ui.backend.writes().length, 0);
});

test('a pin, a second comment, an edit and a delete; the last comment gone removes the pin; numbers are not reused', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  await ui.place('s0', 0.2, 0.2);
  ui.type('First');
  await ui.key('Enter');
  ui.type('Second');
  await ui.key('Enter');
  assert.equal(ui.backend.writes()[1][1].block_id, 'pin-1', 'the second comment is added to the pin');
  assert.equal(ui.backend.writes()[1][1].anchor, undefined, 'with no anchor');
  assert.deepEqual(ui.$$('.design-comments-note').map(note => note.firstChild.textContent), ['First', 'Second']);
  ui.$$('.design-comments-note')[0].querySelector('.design-comments-actions button').click();
  await flush();
  assert.equal(ui.field().placeholder, 'Edit comment');
  assert.equal(ui.field().value, 'First');
  ui.type('First, edited');
  await ui.key('Enter');
  assert.deepEqual(ui.backend.writes()[2][1], { asset_id: 'design-review-q1', comment_id: 'c1', body: 'First, edited' });
  for (const note of ui.$$('.design-comments-note')) assert.ok(note.textContent.includes('Edit'));
  ui.$$('.design-comments-note')[1].querySelectorAll('.design-comments-actions button')[1].click();
  await flush();
  ui.$$('.design-comments-note')[0].querySelectorAll('.design-comments-actions button')[1].click();
  await flush();
  assert.deepEqual(ui.pins(), []);
  assert.deepEqual(ui.groups(), []);
  await ui.place('s0', 0.6, 0.6);
  ui.type('Another');
  await ui.key('Enter');
  assert.deepEqual(ui.pins(), [['2', 's0', '60%', '60%']], 'the deleted number stays used');
});

test('pins show on the current screen only; a panel click moves to the pin\'s screen; whole design opens from the panel and the bar', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  await ui.place('s0', 0.3, 0.3);
  ui.type('On zero');
  await ui.key('Enter');
  await ui.key('Escape');
  await current(ui, 's1');
  assert.deepEqual(ui.pins(), [], 'screen zero\'s pin is not drawn on screen one');
  await ui.place('s1', 0.7, 0.4);
  ui.type('On one');
  await ui.key('Enter');
  assert.deepEqual(ui.pins(), [['2', 's1', '70%', '40%']]);
  ui.$$('.design-comments-head')[0].click();
  await flush();
  assert.equal(ui.$('.design-screen.is-current').dataset.view, 's0');
  assert.deepEqual(ui.pins(), [['1', 's0', '30%', '30%']]);
  ui.$('.design-comments-whole').click();
  await flush();
  assert.equal(ui.document.activeElement, ui.field());
  ui.type('The whole thing');
  await ui.key('Enter');
  const whole = ui.backend.writes().at(-1)[1];
  assert.equal(whole.section_id, 'design');
  assert.equal(whole.block_id, 'whole');
  assert.equal(whole.anchor, undefined);
  assert.deepEqual(ui.groups(), ['1Pin 1Screen 0', '2Pin 2Screen 1', 'Whole design']);
  assert.equal(ui.$('.design-comments-count').textContent, '3');
  ui.mode('Preview').click();
  await flush();
  assert.deepEqual(ui.pins(), [], 'Preview hides the pins');
  assert.equal(ui.$('.is-annotating'), null);
  ui.bar('.design-answer-rest .design-answer-button').click();
  await flush();
  assert.equal(ui.mode('Preview').getAttribute('aria-pressed'), 'true', 'in Preview Give feedback stays in Preview');
  assert.equal(ui.bar('.design-answer-bar').dataset.view, 'write', 'and opens today\'s box');
});

test('Give feedback: in Preview today\'s typed and spoken box, with or without a comment store; in Comment the whole design', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  assert.equal(ui.$('.design-comment-switch').hidden, false, 'the store is proven');
  const give = () => ui.bar('.design-answer-rest .design-answer-button');
  give().click();
  await flush();
  assert.equal(ui.bar('.design-answer-bar').dataset.view, 'write', 'Preview opens the box');
  assert.equal(ui.document.activeElement, ui.bar('.design-answer-text'));
  assert.equal(ui.mode('Preview').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.$('.design-comments').hidden, true);
  ui.bar('.design-answer-foot .design-answer-button').click();
  await flush();
  await ui.comment();
  give().click();
  await flush();
  assert.notEqual(ui.bar('.design-answer-bar').dataset.view, 'write', 'Comment never opens the box');
  assert.ok(ui.$('.design-comments-group.is-selected').textContent.startsWith('Whole design'), 'Comment opens the whole design');
  assert.equal(ui.document.activeElement, ui.field());
});

test('the box and Comment are never open together: Comment closes an empty box and waits while the box has words', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  ui.bar('.design-answer-rest .design-answer-button').click();
  await flush();
  const box = ui.bar('.design-answer-text');
  box.value = 'Move the totals up.';
  box.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  ui.mode('Comment').focus();
  await ui.comment();
  assert.equal(ui.mode('Preview').getAttribute('aria-pressed'), 'true', 'Comment waits while the box has words');
  assert.equal(ui.$('.design-comments').hidden, true);
  assert.equal(ui.bar('.design-answer-bar').dataset.view, 'write');
  assert.equal(ui.document.activeElement, box, 'the box takes the focus back');
  assert.equal(box.value, 'Move the totals up.');
  box.value = '   ';
  box.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await ui.comment();
  assert.equal(ui.mode('Comment').getAttribute('aria-pressed'), 'true', 'an empty box gives way');
  assert.notEqual(ui.bar('.design-answer-bar').dataset.view, 'write', 'and closes');
  assert.equal(ui.$('.design-comments').hidden, false);
});

test('the bar: Approve with none, Send feedback n with comments, held while a save is in flight, n comments sent, then Feedback sent', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  assert.equal(ui.bar('.design-answer-approve').hidden, false);
  assert.equal(ui.bar('.design-answer-send-comments').hidden, true);
  const line = ui.bar('.design-answer-line').textContent;
  await ui.comment();
  assert.equal(ui.bar('.design-answer-line').textContent, line, 'no comment yet, so the line stays');
  await ui.place('s0', 0.4, 0.4);
  ui.type('One');
  await ui.key('Enter');
  ui.backend.state.hold = deferred();
  ui.type('Two');
  await ui.key('Enter');
  assert.equal(ui.bar('.design-answer-approve').hidden, true);
  assert.equal(ui.bar('.design-answer-send-comments').hidden, false);
  assert.equal(ui.bar('.design-answer-send-comments').disabled, true, 'Send waits for the save in flight');
  ui.bar('.design-answer-send-comments').click();
  await flush();
  assert.equal(ui.resolves.length, 0);
  ui.backend.state.hold.resolve();
  ui.backend.state.hold = null;
  await flush();
  assert.equal(ui.bar('.design-answer-line').textContent, '1 pin');
  assert.equal(ui.bar('.design-answer-send-comments').disabled, false);
  assert.equal(ui.bar('.design-answer-send-count').textContent, '2');
  ui.bar('.design-answer-send-comments').click();
  await flush();
  assert.deepEqual(ui.resolves.map(call => call.slice(1)), [['yes_no', { custom_text: '2 comments', submit: true }]]);
  assert.equal(ui.bar('.design-answer-bar').dataset.view, 'receipt');
  assert.equal(ui.bar('.design-answer-receipt').textContent, 'Feedback sent');
});

// The panel's line as a person reads it, with Try again when it is offered.
function said(ui) {
  const line = ui.$('.design-comments-error'), again = line.querySelector('button');
  return line.hidden ? '' : line.querySelector('span').textContent + (again.hidden ? '' : ' ' + again.textContent);
}

test('a Delete that got no reply offers Try again, and a comment that is gone does not', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await onePin(ui);
  const remove = () => [...ui.$$('.design-comments-actions button')].find(button => button.textContent === 'Delete').click();
  ui.backend.state.refuse = { error_code: 'server_overloaded' };
  remove();
  await flush();
  assert.equal(said(ui), 'Not saved. Try again');
  ui.$('.design-comments-error button').click();
  await flush();
  assert.equal(ui.backend.store('q1').comments.length, 0);
  assert.deepEqual(ui.groups(), []);
  assert.equal(said(ui), '');
});

test('comments that stop loading during a draft say so with Try again, and the draft comes back', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await onePin(ui);
  ui.type('A reply');
  ui.backend.state.listFails = 1;
  await changedElsewhere(ui);
  const line = ui.$('.design-comments-orphan-line');
  assert.equal(line.firstChild.textContent, 'Comments did not load.');
  line.querySelector('button').click();
  await flush();
  assert.equal(ui.$('.design-comments-orphan'), null);
  assert.equal(ui.field().value, 'A reply');
});

test('a failed save keeps the draft with a plain error, and the next try sends the same client_ref', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  await ui.place('s0', 0.5, 0.5);
  ui.type('Keep me');
  ui.backend.state.refuse = { error_code: 'server_overloaded' };
  await ui.key('Enter');
  await flush();
  assert.equal(ui.field().value, 'Keep me');
  assert.equal(said(ui), 'Not saved. Try again');
  assert.deepEqual(ui.pins(), [['+', 's0', '50%', '50%']]);
  ui.$('.design-comments-error button').click();
  await flush();
  const [first, second] = ui.backend.writes().map(([, args]) => args.client_ref);
  assert.equal(first, second, 'a retry of the same draft is the same add');
  assert.deepEqual(ui.pins(), [['1', 's0', '50%', '50%']]);
  assert.equal(ui.$('.design-comments-error').hidden, true);
});

test('a change made on another client appears through design_review.update, without a reload', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  const store = ui.backend.store('q1');
  store.pins = 1;
  store.comments.push({ comment_id: 'p1', section_id: 's0', block_id: 'pin-1', excerpt: 'Screen 0', body: 'From the phone',
    anchor: { v: 1, view_id: 's0', x: 0.8, y: 0.1 } });
  ui.control.assetFrame({ type: 'design_review.update', asset_id: 'design-review-q1', question_id: 'q1' });
  await flush();
  assert.deepEqual(ui.pins(), [['1', 's0', '80%', '10%']]);
  assert.deepEqual(ui.groups(), ['1Pin 1Screen 0']);
});

test('a second review of a newer revision shows none of the first one\'s comments', async t => {
  const newer = 'e'.repeat(64);
  const backend = daemon({ q1: { revision_id: REV }, q2: { revision_id: newer } });
  backend.store('q1').comments.push({ comment_id: 'old', section_id: 's0', block_id: 'pin-1', body: 'Old revision',
    anchor: { v: 1, view_id: 's0', x: 0.5, y: 0.5 } });
  const ui = workspace(t, [reviewNotice('q2', ['s0', 's1'], { revision_id: newer })], { backend });
  ui.respond(catalog(board(), newer));
  await ui.view.open({ project_id: 'delivery', design_id: 'big', view_ids: ['s0', 's1'] });
  await flush(16);
  await current(ui, 's0');
  await ui.comment();
  assert.deepEqual(ui.pins(), []);
  assert.deepEqual(ui.groups(), []);
  assert.ok(backend.state.log.every(([, args]) => args.asset_id === 'design-review-q2'));
});

test('at 390 CSS px the panel is the lower panel, with View all and Back, and placing works the same', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])], { width: 390 });
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  assert.ok(ui.$('.is-below-comments'));
  await ui.place('s0', 0.3, 0.6);
  ui.type('Phone width');
  await ui.key('Enter');
  await ui.key('Escape');
  await ui.place('s0', 0.7, 0.2);
  ui.type('Second pin');
  await ui.key('Enter');
  const placed = ui.pins().map(([text, , left, top]) => [text, Math.round(parseFloat(left)), Math.round(parseFloat(top))]);
  assert.deepEqual(placed, [['1', 30, 60], ['2', 70, 20]]);
  const viewAll = ui.$$('.design-comments-text').find(button => button.textContent === 'View all');
  assert.equal(viewAll.hidden, false);
  viewAll.click();
  await flush();
  assert.ok(ui.$('.design-comments').classList.contains('is-expanded'));
  assert.equal(viewAll.textContent, 'Back');
});

// A pin on s0 with one comment, its group selected and the composer empty.
async function onePin(ui, body = 'Only one') {
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  await ui.place('s0', 0.4, 0.4);
  ui.type(body);
  await ui.key('Enter');
}

const changedElsewhere = async ui => {
  ui.control.assetFrame({ type: 'design_review.update', asset_id: 'design-review-q1', question_id: 'q1' });
  await flush();
};

test('Approve stays unavailable while the first save is in flight and until a read shows it, even when that read fails', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  assert.equal(ui.bar('.design-answer-approve').disabled, false);
  await ui.place('s0', 0.4, 0.4);
  ui.type('First');
  ui.backend.state.hold = deferred();
  await ui.key('Enter');
  const approve = ui.bar('.design-answer-approve');
  assert.equal(approve.disabled, true, 'the first save holds Approve');
  approve.click();
  await flush();
  assert.equal(ui.resolves.length, 0);
  ui.backend.state.listFails = 1;
  ui.backend.state.hold.resolve();
  ui.backend.state.hold = null;
  await flush();
  assert.equal(ui.backend.store('q1').comments.length, 1, 'the save landed');
  assert.equal(approve.hidden || approve.disabled, true, 'a failed read after it leaves Approve unavailable');
  approve.click();
  await flush();
  assert.equal(ui.resolves.length, 0, 'no approval over a saved comment');
  await changedElsewhere(ui);
  await ui.comment();
  assert.equal(ui.bar('.design-answer-approve').hidden, true);
  assert.equal(ui.bar('.design-answer-send-count').textContent, '1');
  assert.equal(ui.bar('.design-answer-send-comments').disabled, false);
});

test('while a save is in flight the editor is frozen; a late success clears only what was sent and a late failure keeps it', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  await ui.place('s0', 0.5, 0.5);
  ui.type('Submitted');
  ui.backend.state.hold = deferred();
  await ui.key('Enter');
  ui.type('Newer');
  await flush();
  assert.equal(ui.field().value, 'Submitted', 'typing does not change a draft on its way');
  assert.equal(ui.field().readOnly, true);
  await ui.key('Escape');
  assert.equal(ui.field().value, 'Submitted', 'Escape does not drop it');
  assert.equal(ui.$('.design-comments-cancel').disabled, true);
  ui.$('.design-comments-cancel').click();
  await flush();
  assert.deepEqual(ui.pins(), [['+', 's0', '50%', '50%']]);
  ui.backend.state.hold.resolve();
  ui.backend.state.hold = null;
  await flush();
  assert.deepEqual(ui.backend.writes().map(([, args]) => args.body), ['Submitted']);
  assert.equal(ui.field().value, '');
  assert.deepEqual(ui.pins(), [['1', 's0', '50%', '50%']]);

  ui.type('Second note');
  ui.backend.state.hold = deferred();
  await ui.key('Enter');
  ui.type('Other words');
  await flush();
  assert.equal(ui.field().value, 'Second note');
  ui.backend.state.refuse = { error_code: 'server_overloaded' };
  ui.backend.state.hold.resolve();
  ui.backend.state.hold = null;
  await flush();
  assert.equal(ui.field().value, 'Second note', 'the failed text stays');
  assert.equal(ui.field().readOnly, false);
  assert.equal(said(ui), 'Not saved. Try again');
  ui.type('Second note, longer');
  assert.equal(ui.field().value, 'Second note, longer', 'and can be changed again');
});

test('a reply or an edit whose pin or comment is deleted on another client stays readable with a plain line and Cancel', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await onePin(ui);
  ui.type('A reply');
  ui.backend.store('q1').comments = [];
  await changedElsewhere(ui);
  assert.equal(ui.$('.design-comments-orphan-line').textContent, 'Not saved. Pin deleted.');
  assert.equal(ui.field().value, 'A reply');
  assert.equal(ui.field().readOnly, true);
  ui.$('.design-comments-whole').click();
  await flush();
  assert.equal(ui.field().value, 'A reply', 'it still holds every other action');
  assert.equal(ui.document.activeElement, ui.field());
  await ui.place('s0', 0.9, 0.9);
  assert.deepEqual(ui.pins(), []);
  ui.$('.design-comments-cancel').click();
  await flush();
  assert.equal(ui.$('.design-comments-orphan'), null);
  assert.deepEqual(ui.groups(), []);

  await ui.place('s0', 0.2, 0.2);
  ui.type('Two');
  await ui.key('Enter');
  ui.type('Three');
  await ui.key('Enter');
  ui.$$('.design-comments-note')[0].querySelector('.design-comments-actions button').click();
  await flush();
  ui.type('Two, edited');
  const store = ui.backend.store('q1');
  store.comments = store.comments.filter(note => note.body !== 'Two');
  await changedElsewhere(ui);
  assert.equal(ui.$('.design-comments-orphan-line').textContent, 'No longer here.');
  assert.equal(ui.field().value, 'Two, edited');
  ui.$('.design-comments-cancel').click();
  await flush();
  assert.deepEqual(ui.$$('.design-comments-note').map(note => note.firstChild.textContent), ['Three']);
});

test('a comment being written stays readable when its review is answered in another window, until Cancel', async t => {
  const notice = reviewNotice('q1', ['s0', 's1']);
  const ui = workspace(t, [notice]);
  await onePin(ui);
  ui.type('Half a thought');
  ui.backend.store('q1').open = false;
  ui.control.update({ notifications: [] });
  await flush();
  assert.equal(ui.field().value, 'Half a thought');
  assert.equal(ui.field().readOnly, true);
  assert.equal(ui.$('.design-comments-orphan-line').textContent, 'Not saved. Review closed.');
  assert.equal(ui.$('.design-answer').hidden, true, 'the bar leaves as before');
  ui.$('.design-comments-cancel').click();
  await flush();
  assert.equal(ui.$('.design-comments'), null);
  assert.equal(ui.$('.design-comment-switch'), null, 'Comment leaves with its review');
  assert.ok(ui.hit('s0'), 'the set stays');
});

test('Back, the crumb, Whole board, Close and Escape all wait for a draft, an edit and a save in flight', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await onePin(ui);
  const ways = {
    Back: () => ui.$('.design-board-bar [aria-label="Back"]').click(),
    crumb: () => ui.$('.design-project-crumb').click(),
    'Whole board': () => ui.$('.design-whole').click(),
    Close: () => ui.$('.design-card-actions [aria-label="Close"]').click(),
    Escape: () => assert.equal(ui.view.handleKey(new ui.window.KeyboardEvent('keydown', { key: 'Escape' })), true),
  };
  const stays = async (what, text) => {
    for (const [name, leave] of Object.entries(ways)) {
      ui.$('.design-stage').focus();
      leave();
      await flush();
      assert.equal(ui.closes(), 0, `${name} during ${what}`);
      assert.equal(ui.$('.design-comments')?.hidden, false, `${name} during ${what} keeps Comment mode`);
      assert.equal(ui.field().value, text, `${name} during ${what} keeps the text`);
      assert.equal(ui.document.activeElement, ui.field(), `${name} during ${what} takes the focus back`);
      assert.equal(ui.$('.design-screen.is-current')?.dataset.view, 's0');
    }
  };
  ui.type('A draft');
  await stays('a draft', 'A draft');
  await ui.key('Escape');
  ui.$$('.design-comments-note')[0].querySelector('.design-comments-actions button').click();
  await flush();
  await stays('an edit', 'Only one');
  await ui.key('Escape');
  ui.type('On its way');
  ui.backend.state.hold = deferred();
  await ui.key('Enter');
  await stays('a save in flight', 'On its way');
  ui.backend.state.hold.resolve();
  ui.backend.state.hold = null;
  await flush();
  ways.Close();
  assert.equal(ui.closes(), 1, 'with nothing held Close closes');
});

test('the Unanchored group shows the saved screen title', async t => {
  const backend = daemon();
  backend.store('q1').pins = 1;
  backend.store('q1').comments.push({ comment_id: 'p1', section_id: 's2', block_id: 'pin-1', excerpt: 'Pricing table', body: 'Not in this set',
    anchor: { v: 1, view_id: 's2', x: 0.5, y: 0.5 } });
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])], { backend });
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  assert.deepEqual(ui.groups(), ['1Pin 1Unanchored · Pricing table']);
  assert.equal(ui.bar('.design-answer-line').textContent, '1 pin');
});

test('an add whose reply was lost is settled under its own client_ref and text before newer text is saved', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  await ui.place('s0', 0.3, 0.3);
  ui.type('Text A');
  ui.backend.state.lose = true;
  await ui.key('Enter');
  assert.equal(ui.field().value, 'Text A');
  assert.equal(said(ui), 'Not saved. Try again');
  ui.type('Text B');
  await ui.key('Enter');
  const [first, replay] = ui.backend.writes().map(([, args]) => args);
  assert.equal(ui.backend.writes().length, 2);
  assert.deepEqual([replay.body, replay.client_ref, replay.block_id], ['Text A', first.client_ref, 'new'], 'the earlier add, as it was sent');
  assert.equal(ui.backend.store('q1').comments.length, 1, 'nothing was added twice');
  assert.equal(ui.field().value, 'Text B', 'the newer text is not taken as saved');
  assert.equal(said(ui), 'Not saved. Try again');
  assert.ok(ui.$('.design-comments-group.is-selected').textContent.startsWith('1Pin 1'));
  await ui.key('Enter');
  const added = ui.backend.writes()[2][1];
  assert.deepEqual([added.block_id, added.body], ['pin-1', 'Text B']);
  assert.notEqual(added.client_ref, first.client_ref);
  assert.deepEqual(ui.backend.store('q1').comments.map(note => note.body), ['Text A', 'Text B']);
});

test('a lost add deleted on another client before it is settled leaves the newer text at its place for a new pin', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  await ui.place('s0', 0.3, 0.3);
  ui.type('Text A');
  ui.backend.state.lose = true;
  await ui.key('Enter');
  ui.backend.store('q1').comments = [];
  await changedElsewhere(ui);
  ui.type('Text B');
  await ui.key('Enter');
  assert.equal(ui.backend.store('q1').comments.length, 0, 'the replay adds nothing');
  assert.equal(ui.$('.design-comments-orphan'), null);
  assert.equal(ui.field().value, 'Text B');
  assert.deepEqual(ui.pins(), [['+', 's0', '30%', '30%']]);
  await ui.key('Enter');
  assert.deepEqual(ui.pins(), [['2', 's0', '30%', '30%']], 'a new pin, the deleted number stays used');
});

test('no pin is placed or drawn over a recorded picture still loading or failed; with a failed one its comments list as unanchored', async t => {
  const backend = daemon();
  const store = backend.store('q1');
  store.pins = 2;
  store.comments.push(
    { comment_id: 'p1', section_id: 's0', block_id: 'pin-1', excerpt: 'Screen 0', body: 'Zero', anchor: { v: 1, view_id: 's0', x: 0.5, y: 0.5 } },
    { comment_id: 'p2', section_id: 's1', block_id: 'pin-2', excerpt: 'Screen 1', body: 'One', anchor: { v: 1, view_id: 's1', x: 0.5, y: 0.5 } });
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])], { backend });
  ui.pictures.mode = 'hold';
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  await ui.comment();
  assert.deepEqual(ui.pins(), []);
  assert.equal(ui.groups()[0], '1Pin 1Screen 0', 'the current screen\'s picture is still loading');
  await ui.place('s0', 0.2, 0.2);
  assert.deepEqual(ui.pins(), [], 'no place is taken over a picture still loading');
  assert.equal(ui.$('.design-comments-field'), null);
  const settle = (view, kind) => {
    for (const image of ui.pictures.held.filter(image => image.closest('.design-screen')?.dataset.view === view)) image.dispatchEvent(new ui.window.Event(kind));
  };
  settle('s0', 'load');
  await flush();
  assert.deepEqual(ui.pins(), [['1', 's0', '50%', '50%']]);
  assert.equal(ui.groups()[0], '1Pin 1Screen 0', 'drawn, it stays as it was');
  // Screen 1's picture fails, whether it was asked for already or is asked for now.
  ui.pictures.mode = 'error';
  settle('s1', 'error');
  await current(ui, 's1');
  settle('s1', 'error');
  await flush();
  assert.ok(ui.$('.design-screen[data-view="s1"] img.design-still-full'));
  assert.equal(ui.groups()[1], '2Pin 2Unanchored · Screen 1');
  await ui.place('s1', 0.2, 0.2);
  assert.deepEqual(ui.pins(), [], 'nor over one that failed');
  assert.equal(ui.backend.writes().length, 0);
});

test('before a screen is chosen nothing is said about a picture', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  await ui.open(['s0', 's1']);
  await ui.comment();
  assert.equal(ui.$('.design-screen.is-current'), null);
  assert.equal(ui.$('.design-comments-error').hidden, true);
});

test('each screen carries its picture state; a picture on its way shows the ring alone, and one that failed says so with Try again', async t => {
  const ui = workspace(t, [reviewNotice('q1', ['s0', 's1'])]);
  ui.pictures.mode = 'hold';
  await ui.open(['s0', 's1']);
  await current(ui, 's0');
  const state = view => ui.$(`.design-screen[data-view="${view}"]`).dataset.picture;
  assert.equal(state('s0'), 'loading');
  await ui.comment();
  const error = () => ui.$('.design-comments-error');
  assert.equal(error().hidden, true);
  await ui.place('s0', 0.2, 0.2);
  assert.deepEqual(ui.pins(), []);
  assert.equal(error().hidden, true, 'waiting has no words');
  assert.ok(ui.$('.design-screen[data-view="s0"] .design-picture-ring'));
  for (const image of ui.pictures.held.filter(image => image.closest('.design-screen')?.dataset.view === 's0')) image.dispatchEvent(new ui.window.Event('load'));
  await flush();
  assert.equal(state('s0'), 'ready');
  assert.equal(ui.$('.design-picture-ring'), null, 'the ring goes once the picture is drawn');
  await ui.place('s0', 0.2, 0.2);
  assert.deepEqual(ui.pins(), [['+', 's0', '20%', '20%']]);
  await ui.key('Escape');
  for (const image of ui.pictures.held.filter(image => image.closest('.design-screen')?.dataset.view === 's1')) image.dispatchEvent(new ui.window.Event('error'));
  await current(ui, 's1');
  for (const image of ui.pictures.held.filter(image => image.closest('.design-screen')?.dataset.view === 's1')) image.dispatchEvent(new ui.window.Event('error'));
  await flush();
  assert.equal(state('s1'), 'failed');
  await ui.place('s1', 0.5, 0.5);
  assert.deepEqual(ui.pins(), []);
  assert.equal(said(ui), 'Picture did not load. Try again');
  assert.equal(ui.backend.writes().length, 0);
  error().querySelector('button').click();
  assert.equal(state('s1'), 'loading');
  assert.equal(error().hidden, true);
  await flush();
  for (const image of ui.pictures.held.filter(image => image.isConnected && image.closest('.design-screen')?.dataset.view === 's1')) image.dispatchEvent(new ui.window.Event('load'));
  await flush();
  assert.equal(state('s1'), 'ready');
  await ui.place('s1', 0.5, 0.5);
  assert.deepEqual(ui.pins(), [['+', 's1', '50%', '50%']]);
});

// ---------------------------------------------------------------- the host forwards the new fields
test('the host forwards anchor and client_ref on asset.comment.add, and nothing new on edit', async () => {
  const shared = require('../main/chat_stream_client');
  const client = new (Object.getPrototypeOf(shared).constructor)();
  const sent = [];
  client.sendCommand = async (payload, prefix) => { sent.push([payload, prefix]); return { ok: true }; };
  try {
    await client.assetCommentAdd({ asset_id: 'design-review-q1', block_id: 'new', body: 'Here', anchor: { v: 1, view_id: 's0', x: 0.5, y: 0.25 }, client_ref: 'ref-1' });
    await client.assetCommentAdd({ asset_id: 'report-1', section_id: 'a', block_id: 'b', body: 'Report' });
    await client.assetCommentEdit({ asset_id: 'design-review-q1', comment_id: 'c1', body: 'Again', anchor: { v: 1 } });
  } finally { client.destroy(); }
  assert.deepEqual(sent[0], [{ type: 'asset.comment.add', asset_id: 'design-review-q1', block_id: 'new', body: 'Here',
    anchor: { v: 1, view_id: 's0', x: 0.5, y: 0.25 }, client_ref: 'ref-1' }, 'asset']);
  assert.equal('anchor' in sent[1][0] || 'client_ref' in sent[1][0], false);
  assert.equal('anchor' in sent[2][0], false);
});

test('through the IPC bridge a daemon refusal reaches the store by name, and the new fields reach the host', async () => {
  const { registerAssetIpcHandlers } = require('../main/asset_ipc_bridge');
  const { normalizeChatStreamError } = require('../main/cc_handlers');
  const handlers = new Map(), sent = [];
  const refusal = step('refuse-closed');
  const host = {
    assetCommentAdd: async args => { sent.push(args); throw refusal; },
    assetCommentsList: async () => ({ ...step('list'), design_review: { ...step('list').design_review } }),
  };
  registerAssetIpcHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, host, normalizeChatStreamError);
  const cc = {
    assetCommentsList: args => handlers.get('chat-stream:asset-comments-list')(null, args),
    assetCommentAdd: args => handlers.get('chat-stream:asset-comment-add')(null, args),
  };
  const handle = createDesignComments({ cc }).for({ id: FIXTURE.question_id, revision_id: FIXTURE.revision_id });
  await flush();
  assert.equal(handle.ready(), true);
  assert.deepEqual(await handle.addWhole('Too late', 'ref-9'), { comment: null, code: 'design_review_closed' });
  assert.equal(handle.error(), 'Not saved. Review closed.');
  assert.equal(sent[0].client_ref, 'ref-9');
  assert.equal(sent[0].block_id, 'whole');
});
