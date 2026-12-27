'use strict';

// Selecting text in a report on the current app at /: a real pointer drag and the real
// copy and select-all commands. The report and its comments are stubbed in the page;
// what a comment change and a new publication do to the page is covered in
// test/next_report_card_view.test.js.

const fs = require('node:fs');
const path = require('node:path');
const { visit } = require('./real_page');

const { daemonPath } = require('./daemon_checkout');
const FIRST = 'Copy this exact report passage before it vanishes.';
const SECOND = 'Second block remains readable after comments.';
const json = JSON.stringify;
const part = id => `.report-body .slot-asset-report-block[data-block-id="${id}"] .slot-asset-report-block-body`;

async function realPageReportSelection(ctx) {
  const { session, report, timeoutMs } = ctx;
  if (!ctx.fixture) { report.note('no hermetic profile: skipping report selection'); return; }
  const wait = (expression, label) => session.waitFor(expression, { timeoutMs, label });
  const card = JSON.parse(fs.readFileSync(daemonPath('services/chat-stream-v2/tests/fixtures/typed_cards_report_v1.json'), 'utf8')).cards[0];
  const target = card.card.report;
  const body = { schema_version: 1, title: 'Selection report', sections: [{ id: 'sec', title: 'Findings', status: 'in_progress', blocks: [
    { id: 'first', type: 'para', runs: [{ type: 'text', text: FIRST }] },
    { id: 'second', type: 'para', runs: [{ type: 'text', text: SECOND }] },
  ] }] };
  const notice = { notification_id: 'selection-notice', producer: 'agent_question.v1', state: 'open', title: card.title, body: card.body,
    actions: [{ kind: 'yes_no' }], question: { question_id: 'selection-question', producer_stream_id: ctx.fixture.streamId, spec_id: null,
      response_mode: card.response_mode, options: card.options, state: 'open', allow_custom: true, card: card.card } };
  const frame = value => `window.__selectionSocket.dispatchEvent(new MessageEvent('message', { data: ${json(json({ event: 'chat-stream:frame', args: [value], fixture: true }))} }))`;
  const capture = await session.send('Page.addScriptToEvaluateOnNewDocument', { source:
    '(() => { const Native = window.WebSocket; window.WebSocket = class extends Native { constructor(...args) { super(...args); window.__selectionSocket = this; } }; })()' });
  const mouse = (type, at, buttons) => session.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons, clickCount: 1 });
  // DOM presence can precede the first paint and the final font metrics.
  // Measure both endpoints together and verify the actual Chromium hit targets.
  const points = (from, start, to, end) => wait(`(async () => {
    await document.fonts.ready;
    const paint = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
    const measure = () => ${json([[part(from) + ' p', start], [part(to) + ' p', end]])}.map(([selector, offset]) => {
      const text = document.querySelector(selector)?.firstChild;
      if (!text || text.nodeType !== Node.TEXT_NODE) return null;
      const range = document.createRange();
      range.setStart(text, offset); range.setEnd(text, offset + 1);
      const box = range.getBoundingClientRect();
      const x = box.left + Math.min(1, box.width / 4), y = box.top + box.height / 2;
      const hit = document.caretRangeFromPoint(x, y);
      return hit?.startContainer === text && hit.startOffset === offset ? { x, y } : null;
    });
    await paint();
    const first = measure();
    await paint();
    const second = measure();
    return second.every(Boolean) && JSON.stringify(first) === JSON.stringify(second) && second;
  })()`, 'stable report text under both pointer positions');
  const selected = () => session.eval('getSelection().toString()');
  const clear = () => session.eval('getSelection().removeAllRanges()');
  async function drag(from, start, to, end) {
    const [a, b] = await points(from, start, to, end);
    await mouse('mouseMoved', a, 0);
    await mouse('mousePressed', a, 1);
    await mouse('mouseMoved', { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 1);
    await mouse('mouseMoved', b, 1);
    await session.eval('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
    const held = await selected();
    await mouse('mouseReleased', b, 0);
    return { held, released: await selected(), panel: await session.eval("!!document.querySelector('.report-body .slot-asset-report-panel.is-open')") };
  }
  const key = (letter, command) => session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, key: letter,
    code: 'Key' + letter.toUpperCase(), windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), commands: [command] });
  try {
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await visit(ctx);
    await session.eval(`(() => {
      const comments = window.__selectionComments = [];
      window.cc.promptList = async () => ({ ok: true, questions: [] });
      window.cc.assetGet = async () => ({ ok: true, asset: { asset_id: ${json(target.asset_id)}, title: ${json(body.title)}, body: ${json(body)}, revision: 1 } });
      window.cc.assetCommentsList = async () => ({ ok: true, comments: comments.slice() });
    })()`);
    await session.eval(frame({ type: 'notification', notification: notice }));
    await wait("document.querySelector('.rail-button[aria-label^=\"Questions\"]')?.dataset.count === '1'", 'the report question is counted');
    await session.click('.rail-button[aria-label^="Questions"]');
    await wait("!!document.querySelector('.nq-report-tile')", 'the report tile');
    await session.click('.nq-report-tile');
    await wait(`!!document.querySelector(${json(part('second') + ' p')})`, 'the report beside the card');

    const within = await drag('first', 0, 'first', 20);
    report.ok('a pointer drag selects the exact text and keeps it through the release',
      within.held === FIRST.slice(0, 20) && within.released === within.held && !within.panel, within);

    // Read what would reach the clipboard: a page handler may replace the selection.
    await session.eval(`window.__selectionCopied = null; window.addEventListener('copy', event => { window.__selectionCopied =
      event.defaultPrevented ? event.clipboardData.getData('text/plain') : getSelection().toString(); }, { once: true });`);
    await key('c', 'copy');
    const copied = await session.eval('window.__selectionCopied');
    report.ok('the copy command carries the selected report text', copied === FIRST.slice(0, 20), { copied });

    await session.eval(`window.__selectionComments.push({ comment_id: 'c1', section_id: 'sec', block_id: 'first', body: 'From elsewhere', resolved: false })`);
    await session.eval(frame({ type: 'asset.update', session_key: { stream_id: target.stream_id }, asset_id: target.asset_id, revision: 1 }));
    await wait(`document.querySelector('.report-body [data-block-id="first"] .slot-asset-report-comment-pin')?.textContent === '1'`, 'the comment marker');
    report.ok('a comment arriving keeps the selection', await selected() === FIRST.slice(0, 20));

    await clear();
    const across = await drag('first', 5, 'second', 12);
    report.ok('a drag across two parts keeps its selection on the final part',
      across.held.includes('report passage') && across.held.includes('Second') && across.released === across.held && !across.panel, across);

    await clear();
    await session.click(part('second'));
    await key('a', 'selectAll');
    const all = await selected();
    report.ok('select-all from the report includes both parts', all.includes(FIRST) && all.includes(SECOND), { length: all.length });
    if (report.dir) await session.screenshot(path.join(report.dir, 'real-page-report-selection.png'));
  } finally {
    await session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: capture.identifier });
    await session.send('Emulation.clearDeviceMetricsOverride', {});
  }
}

module.exports = { realPageReportSelection };
