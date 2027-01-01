'use strict';

// Comment mode in Design on Web against the gate's daemon (spec_pentacle__design_review_anchored_comments_2026_12,
// Validation: Web hermetic gate). The review is seeded by seed_design_review.py, the same seed the phone's
// simulator journey uses: a two-screen board, its pictures in the daemon's blob store, the review asked by a
// seat, and a second operator connection that comments as another client would.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SEED = path.join(__dirname, 'seed_design_review.py');
const PROJECT = 'review-comments', BOARD = 'review-board';
const FIRST = 'overview', SECOND = 'detail';

const current = '.design-screen.is-current';
const hitOf = view => `.design-screen-hit[data-value="${view}"]`;
const pinOf = n => `.design-pin[aria-label="Pin ${n}"]`;
const mode = name => `[...document.querySelectorAll('.design-comment-mode')].find(b => b.textContent === ${JSON.stringify(name)})`;
const selected = '.design-comments-group.is-selected';
const field = '.design-comments-field';
const pins = `JSON.stringify([...document.querySelectorAll('${current} .design-pin')].map(pin => pin.textContent))`;
// Every control of the bar that shows lies in the card, on no other, and is what a click on it meets.
const barFree = `(() => {
  const shown = [...document.querySelectorAll('.design-bar button')].filter(b => b.getClientRects().length).map(b => [b, b.getBoundingClientRect()]);
  const card = document.querySelector('.design-bar').getBoundingClientRect();
  return shown.length > 3 && shown.every(([b, r], i) => r.left >= card.left && r.right <= card.right && b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    && shown.every(([, o], j) => i === j || r.right <= o.left || o.right <= r.left || r.bottom <= o.top || o.bottom <= r.top));
})()`;
// The current picture lies whole in the drawing, which ends where the panel begins.
const pictureFree = `(() => {
  const r = document.querySelector('${current} .design-screen-hit').getBoundingClientRect(), d = document.querySelector('.design-drawing').getBoundingClientRect();
  const panel = document.querySelector('.design-comments'), p = panel.hidden ? null : panel.getBoundingClientRect();
  return r.width > 60 && r.left >= d.left && r.right <= d.right && r.top >= d.top && r.bottom <= d.bottom && (!p || d.bottom <= p.top + 1 || d.right <= p.left + 1);
})()`;
const noOverflow = 'document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth';

function wait(ctx, expression, label, timeoutMs = ctx.timeoutMs) {
  return ctx.session.waitFor(expression, { timeoutMs, label });
}

function check(ctx, description, expression) {
  return ctx.session.eval(expression).then(result => ctx.report.ok(description, Boolean(result), result));
}

async function key(ctx, value, modifiers = 0) {
  await ctx.session.send('Input.dispatchKeyEvent', { type: 'keyDown', key: value, modifiers });
  await ctx.session.send('Input.dispatchKeyEvent', { type: 'keyUp', key: value, modifiers });
}

async function press(ctx, selectorOrExpression) {
  const expression = selectorOrExpression.startsWith('[...') ? selectorOrExpression : `document.querySelector(${JSON.stringify(selectorOrExpression)})`;
  await wait(ctx, `!!(${expression})`, 'control ' + selectorOrExpression);
  await ctx.session.eval(`(${expression}).click(), true`);
}

// What a click on a screen meets: its picture state, the camera's last two frames and the element under
// the point. A click waits for a person's view of it (the recorded picture drawn, the camera at rest, the
// screen itself under the point), and every place reports it, so a red run names what was in the way.
const clickState = (view, x, y) => `new Promise(done => {
  const hit = document.querySelector(${JSON.stringify(hitOf(view))});
  if (!hit) return done({ missing: ${JSON.stringify(view)} });
  const point = () => { const r = hit.getBoundingClientRect(); return [r.left + r.width * ${x}, r.top + r.height * ${y}]; };
  const before = point();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const [px, py] = point(), under = document.elementFromPoint(px, py);
    done({ x: px, y: py, picture: hit.closest('.design-screen').dataset.picture ?? null,
      current: document.querySelector('${current}')?.dataset.view ?? null,
      still: px === before[0] && py === before[1], onScreen: !!under && hit.contains(under),
      under: under ? [under.tagName.toLowerCase(), under.className, under.dataset?.value ?? ''].join(' ') : null,
      notice: document.querySelector('.design-comments-error:not([hidden])')?.textContent ?? '' });
  }));
})`;

async function clickAt(ctx, view, x, y) {
  const ready = `${clickState(view, x, y)}.then(s => s.picture === 'ready' && s.still && s.onScreen ? s : false)`;
  let at;
  try {
    at = await wait(ctx, ready, `the click point on ${view} at ${x}, ${y}`);
  } catch (error) {
    const state = await ctx.session.eval(clickState(view, x, y));
    ctx.report.diagnostic(`click not ready on ${view} at ${x}, ${y}`, state);
    await ctx.session.screenshot(path.join(ctx.report.dir, 'next-design-comments-not-ready.png'));
    throw new Error(`${error.message}: ${JSON.stringify(state)}`);
  }
  ctx.report.diagnostic(`click ready on ${view} at ${x}, ${y}`, at);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await ctx.session.send('Input.dispatchMouseEvent', { x: at.x, y: at.y, type, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
  }
  return at;
}

// A wait after a click that, on a timeout, says what the click met then.
async function after(ctx, view, x, y, expression, label) {
  try {
    await wait(ctx, expression, label);
  } catch (error) {
    const state = await ctx.session.eval(clickState(view, x, y));
    ctx.report.diagnostic(`after the click on ${view} at ${x}, ${y}: ${label}`, state);
    throw new Error(`${error.message}: ${JSON.stringify(state)}`);
  }
}

async function write(ctx, text) {
  await wait(ctx, `document.activeElement === document.querySelector('${field}')`, 'the composer has the focus');
  await ctx.session.send('Input.insertText', { text });
}

async function save(ctx, text, expectNotes) {
  await write(ctx, text);
  await key(ctx, 'Enter');
  await wait(ctx, `document.querySelectorAll('${selected} .design-comments-note').length === ${expectNotes} && !document.querySelector('${field}').value`, 'saved: ' + text);
}

async function place(ctx, view, x, y, text, number) {
  await clickAt(ctx, view, x, y);
  await after(ctx, view, x, y, `${pins}.includes('+')`, 'a new pin on ' + view);
  await save(ctx, text, 1);
  await wait(ctx, `${pins}.includes(${JSON.stringify(String(number))})`, 'pin ' + number);
}

async function openReview(ctx, review, width, { full = true } = {}) {
  await ctx.session.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
  const address = `/next/design/${review.project_id}/${review.design_id}?rev=${review.revision_id}&set=${FIRST},${SECOND}`;
  await ctx.session.send('Page.navigate', { url: new URL(ctx.url).origin + address });
  await wait(ctx, `!!document.querySelector('.design-board:not([hidden]) .design-screen') && !document.querySelector('.design-answer').hidden`, 'the set with its bar');
  await wait(ctx, `!!document.querySelector('.design-comment-switch:not([hidden])')`, 'the comment store proven');
  if (full && width > 600) await press(ctx, '.design-card [aria-label="Full screen"]');
  await press(ctx, hitOf(FIRST));
  await wait(ctx, `document.querySelector('${current}')?.dataset.view === '${FIRST}'`, 'the first screen current');
  await press(ctx, mode('Comment'));
  await wait(ctx, `!!document.querySelector('.is-annotating') && !document.querySelector('.design-comments').hidden`, 'Comment mode');
}

function seeder(ctx) {
  const run = (...args) => {
    const out = execFileSync(ctx.python || 'python3', [SEED, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
    return JSON.parse(out.trim().split('\n').at(-1));
  };
  const scratch = ctx.runtime.fixtureScratch, dir = path.join(scratch, 'design-comments');
  fs.mkdirSync(dir, { recursive: true });
  const H = require('./next_lanes_harness');
  const token = path.join(dir, 'producer.token');
  fs.writeFileSync(token, ctx.runtime.fixtureTokens[H.PRODUCER], { mode: 0o600 });
  const port = String(ctx.runtime.fixtureDaemonPort);
  return {
    dir,
    async review(tag, key) {
      const board = path.join(dir, tag + '-board.json'), out = path.join(dir, key + '.json');
      const staged = run('board', '--library', path.join(scratch, 'design-library'), '--staging', path.join(dir, 'staging-' + tag), '--tag', tag, '--out', board);
      await wait(ctx, `fetch('/api/designs').then(r => r.json()).then(c => c.projects.some(p => p.id === ${JSON.stringify(PROJECT)} && p.sync === 'verified' && p.revision_id === ${JSON.stringify(staged.revision_id)}))`, 'board verified', 15000);
      return { ...run('ask', '--port', port, '--producer', H.PRODUCER, '--token-file', token, '--blob-root', path.join(scratch, 'blobs'),
        '--board', board, '--question-id', H.QUESTION_PREFIX + key, '--out', out), file: out };
    },
    operator: () => run('operator', '--registry', path.join(scratch, 'operator-auth', 'registry.json'), '--out', path.join(dir, 'operator.token')),
    comment: (review, ...where) => run('comment', '--port', port, '--operator-token-file', path.join(dir, 'operator.token'), '--review', review.file, ...where),
    list: review => run('list', '--port', port, '--review', review.file, '--token-file', token),
  };
}

async function designComments(ctx) {
  assert.ok(ctx.runtime.fixtureScratch && ctx.runtime.fixtureDaemonPort, 'the design comments journey needs the isolated web fixture');
  const H = require('./next_lanes_harness');
  const { session, report } = ctx;
  const seed = seeder(ctx);
  const ownedIds = [];
  const shot = name => session.screenshot(path.join(report.dir, 'next-design-comments-' + name + '.png'));
  try {
    const first = await seed.review('one', 'design-comments-a');
    ownedIds.push(first.question_id);
    report.ok('the seed asked one review with a proven comment store', first.proof?.open === true && first.asset_id === 'design-review-' + first.question_id, first.proof);
    seed.operator();

    await openReview(ctx, first, 1440);
    await check(ctx, 'Comment shows the recorded picture, not the live frame, with a crosshair',
      `!document.querySelector('${current} .design-live') && getComputedStyle(document.querySelector('${current} .design-screen-hit')).cursor === 'crosshair'`);
    await check(ctx, 'with no comment yet the bar stays as it is in Preview', `/asks · |^Review · /.test(document.querySelector('.design-answer-line').textContent) && !document.querySelector('.design-answer-approve').hidden`);

    // Two pins on the first screen, one on the second; a second comment on pin 1.
    // After a save the composer stays open and empty, so the next click on the picture places the next pin.
    await place(ctx, FIRST, 0.3, 0.4, 'Let me switch weeks here.', 1);
    await place(ctx, FIRST, 0.7, 0.6, 'Show the split by project.', 2);
    await press(ctx, pinOf(1));
    await wait(ctx, `document.querySelector('${selected} .design-comments-name')?.textContent === 'Pin 1'`, 'pin 1 selected');
    await check(ctx, 'a pin with comments offers Add another comment', `document.querySelector('${field}').placeholder === 'Add another comment'`);
    await ctx.session.eval(`document.querySelector('${field}').focus(), true`);
    await save(ctx, 'Keep the label to one word.', 2);
    await press(ctx, hitOf(SECOND));
    await wait(ctx, `document.querySelector('${current}')?.dataset.view === '${SECOND}'`, 'a click on another screen selects it');
    await check(ctx, 'pins show for the current screen only', `${pins} === '[]'`);
    await place(ctx, SECOND, 0.5, 0.25, 'Only for this project.', 3);
    await shot('pins-1440');

    // A draft holds every other action and survives a click elsewhere; Escape cancels it.
    await write(ctx, 'A thought in progress');
    await check(ctx, 'the answer bar hides while a draft exists', `document.querySelector('.design-answer').classList.contains('is-drafting')`);
    await press(ctx, hitOf(FIRST));
    await check(ctx, 'a draft survives a click elsewhere: same screen, same words, the focus back',
      `document.querySelector('${current}').dataset.view === '${SECOND}' && document.querySelector('${field}').value === 'A thought in progress' && document.activeElement === document.querySelector('${field}')`);
    await key(ctx, 'Escape');
    await wait(ctx, `!document.querySelector('${field}')?.value && !document.querySelector('.design-answer').classList.contains('is-drafting')`, 'Escape cancels the draft');

    // A panel click moves screens; edit a comment; delete pin 2's only comment.
    await press(ctx, `[...document.querySelectorAll('.design-comments-head')].find(head => head.textContent.startsWith('1Pin 1'))`);
    await wait(ctx, `document.querySelector('${current}').dataset.view === '${FIRST}'`, 'a panel click goes to the pin\'s screen');
    await press(ctx, `[...document.querySelectorAll('${selected} .design-comments-actions button')].find(b => b.textContent === 'Edit')`);
    await wait(ctx, `document.querySelector('${field}').placeholder === 'Edit comment' && document.activeElement === document.querySelector('${field}')`, 'editing');
    await ctx.session.eval(`document.querySelector('${field}').select(), true`);
    await ctx.session.send('Input.insertText', { text: 'Let me switch weeks without leaving.' });
    await key(ctx, 'Enter');
    await wait(ctx, `[...document.querySelectorAll('${selected} .design-comments-note')].some(n => n.firstChild.textContent === 'Let me switch weeks without leaving.')`, 'the edit is saved');
    await press(ctx, pinOf(2));
    await wait(ctx, `document.querySelector('${selected} .design-comments-name')?.textContent === 'Pin 2'`, 'pin 2 selected');
    await press(ctx, `[...document.querySelectorAll('${selected} .design-comments-actions button')].find(b => b.textContent === 'Delete')`);
    await wait(ctx, `!document.querySelector('${pinOf(2)}') && ![...document.querySelectorAll('.design-comments-name')].some(n => n.textContent === 'Pin 2')`, 'the last comment gone removes the pin');

    // The whole design, from the panel's button.
    await press(ctx, '.design-comments-whole');
    await save(ctx, 'Keep this layout.', 1);
    await check(ctx, 'groups are pins in number order, then the whole design',
      `JSON.stringify([...document.querySelectorAll('.design-comments-name')].map(n => n.textContent)) === '["Pin 1","Pin 3","Whole design"]' && document.querySelector('.design-comments-count').textContent === '4'`);
    await check(ctx, 'the bar: status line and Send feedback 4',
      `document.querySelector('.design-answer-line').textContent === '2 pins · Whole design' && document.querySelector('.design-answer-approve').hidden && !document.querySelector('.design-answer-send-comments').hidden && document.querySelector('.design-answer-send-count').textContent === '4'`);
    for (const theme of ['light', 'dark']) {
      await ctx.session.eval(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}, true`);
      await check(ctx, 'no horizontal overflow in Comment mode, ' + theme, noOverflow);
      await shot('panel-' + theme + '-1440');
    }

    // Preview hides the annotations and returns the interactive design.
    await press(ctx, mode('Preview'));
    await wait(ctx, `!document.querySelector('.is-annotating') && !document.querySelector('.design-pin') && document.querySelector('.design-comments').hidden && !!document.querySelector('${current} .design-live')`, 'Preview is the live design');
    report.ok('Preview hides the pins and the panel and loads the live frame again', true);
    await press(ctx, mode('Comment'));
    await wait(ctx, `${pins} === '["1"]'`, 'back in Comment mode');

    // Send feedback answers with the count; the agent reads the store.
    await press(ctx, '.design-answer-send-comments');
    await wait(ctx, `!document.querySelector('.design-answer-receipt')?.hidden && /^Feedback sent/.test(document.querySelector('.design-answer-receipt').textContent)`, 'Feedback sent');
    await shot('sent-1440');
    const answered = await session.eval(`window.cc.promptList({ open: false }).then(reply => reply.questions.find(q => q.question_id === ${JSON.stringify(first.question_id)}))`);
    report.ok('the answer is the stored count with no selection', answered?.state === 'answered' && answered.answer?.custom_text === '4 comments' && !(answered.answer?.selections || []).length, answered?.answer);
    const read = seed.list(first);
    const pinned = read.comments.filter(c => c.anchor), whole = read.comments.filter(c => c.block_id === 'whole');
    const near = (comment, view, x, y) => comment.anchor.view_id === view && Math.abs(comment.anchor.x - x) < 0.02 && Math.abs(comment.anchor.y - y) < 0.02;
    report.ok('the asking seat reads three pinned comments at their places and one whole-design comment without an anchor',
      pinned.length === 3 && whole.length === 1 && whole[0].anchor == null && read.design_review?.open === false
        && pinned.filter(c => c.block_id === 'pin-1').every(c => near(c, FIRST, 0.3, 0.4)) && pinned.filter(c => c.block_id === 'pin-1').length === 2
        && pinned.some(c => c.block_id === 'pin-3' && near(c, SECOND, 0.5, 0.25)), read.comments.map(c => [c.block_id, c.anchor, c.body]));

    // A second review of a newer revision shows none of them; another client's pin appears without a reload.
    const second = await seed.review('two', 'design-comments-b');
    ownedIds.push(second.question_id);
    report.ok('the second review is of a newer revision', second.revision_id !== first.revision_id, [first.revision_id, second.revision_id]);
    await openReview(ctx, second, 1440);
    await check(ctx, 'the newer review shows none of the first review\'s comments',
      `${pins} === '[]' && document.querySelector('.design-comments-count').textContent === '0' && !document.querySelector('.design-comments-group')`);
    seed.comment(second, '--view', FIRST, '--x', '0.6', '--y', '0.5', '--body', 'From the other client.');
    await wait(ctx, `${pins} === '["1"]'`, 'another client\'s pin appears without a reload');
    report.ok('a comment from the second operator connection appears through design_review.update', true);

    // The narrow card beside the assistant and Lanes: the panel goes below the picture, and nothing in the bar overlaps.
    await openReview(ctx, second, 1440, { full: false });
    await check(ctx, 'in a narrow card the panel is the lower panel', `document.querySelector('.design-card').clientWidth < 860 && !!document.querySelector('.is-below-comments')`);
    await check(ctx, 'in a narrow card the bar keeps its buttons apart and Close free', barFree);
    await place(ctx, FIRST, 0.4, 0.2, 'Narrow card pin.', 2);
    await shot('pins-narrow-card');
    await check(ctx, 'the picture fits above the panel', pictureFree);
    await press(ctx, mode('Preview'));
    await wait(ctx, `document.querySelector('.design-comments').hidden`, 'Preview in the narrow card');
    await check(ctx, 'Preview gives the picture the whole card again', pictureFree);
    await shot('preview-narrow-card');

    // The placing steps at 390 CSS px: the lower panel.
    await openReview(ctx, second, 390);
    await check(ctx, 'at 390 the panel is the lower panel', `!!document.querySelector('.is-below-comments')`);
    await check(ctx, 'at 390 the bar keeps its buttons apart and Close free', barFree);
    await shot('list-390');
    await place(ctx, FIRST, 0.2, 0.3, 'Phone width pin.', 3);
    await place(ctx, FIRST, 0.8, 0.7, 'Another at phone width.', 4);
    await check(ctx, 'at 390: no horizontal overflow, View all offered', `${noOverflow} && [...document.querySelectorAll('.design-comments-text')].some(b => b.textContent === 'View all' && !b.hidden)`);
    await shot('pins-390');
    const phoneRead = seed.list(second);
    report.ok('pins placed at 390 are stored at their places', phoneRead.comments.some(c => c.block_id === 'pin-3' && near(c, FIRST, 0.2, 0.3))
      && phoneRead.comments.some(c => c.block_id === 'pin-4' && near(c, FIRST, 0.8, 0.7)), phoneRead.comments.map(c => [c.block_id, c.anchor]));
  } finally {
    await H.cleanupQuestions(ctx, ownedIds, report);
    fs.rmSync(path.join(ctx.runtime.fixtureScratch, 'design-library', 'projects', PROJECT), { recursive: true, force: true });
    await session.send('Emulation.clearDeviceMetricsOverride');
    await session.send('Page.navigate', { url: ctx.url });
    await wait(ctx, 'document.readyState === "complete" && !!document.querySelector(".next-app")', 'restore original workspace');
  }
}

module.exports = [
  ['next-design-comments', designComments],
];
module.exports.internals = { seeder, PROJECT, BOARD };
