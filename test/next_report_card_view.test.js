'use strict';

// The version 1 report opened beside a Web question card: what it draws, what stays inert,
// what a reader can do with it and what a comment change leaves alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { createQuestions } = require('../renderer/next/questions');

const FIXTURE = path.join(require('./daemon-fixtures.cjs'), 'typed_cards_report_v1.json');
const CARD = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')).cards[0];
const STREAM = CARD.card.report.stream_id;
// The viewer remembers each report's folds and filter, so every opening reads its own asset.
let openings = 0;

const para = (id, ...runs) => ({ id, type: 'para', runs });
const text = value => ({ type: 'text', text: value });
const REPORT = {
  schema_version: 1,
  title: 'Slice report',
  sections: [
    { id: 'moves', title: '<img src=x onerror=alert(1)>', status: 'dispatched', blocks: [
      para('b1', text('Copy this exact report passage.')),
      para('b2', text('Second part remains readable. <script>window.broken=1</script>'),
        { type: 'chip', text: 'lead_lock', variant: 'typed', kind: 'epic' },
        { type: 'link', text: 'bad link', href: 'javascript:alert(1)' },
        { type: 'chip', text: 'bad chip', variant: 'link', href: 'javascript:alert(2)' },
        { type: 'link', text: 'good link', href: 'https://example.test/path' },
        { type: 'sparkline', text: 'later' }),
      { id: 'table', type: 'table', columns: ['Item', 'State'], rows: [[[text('db')], [text('verified')]]] },
      { id: 'note', type: 'callout', kind: 'warn', title: 'Watch', runs: [text('Careful.')] },
      { id: 'odd', type: 'timeline' },
    ] },
    { id: 'stuck', title: 'Stalled work', status: 'stalled', blocks: [para('b3', text('Waiting.'))] },
  ],
};

const flush = async (turns = 12) => { for (let i = 0; i < turns; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const comment = (id, blockId, body) => ({ comment_id: id, section_id: blockId === 'b3' ? 'stuck' : 'moves', block_id: blockId, body, created_at: '2026-12-15T03:00:00Z', resolved: false });

async function openReport(t, { comments = [], refuseAdd, body: published = REPORT, streams = [STREAM] } = {}) {
  const asset = `report-${++openings}`;
  const dom = new JSDOM('<!doctype html><div id="card"></div><div id="seat"></div>', { url: 'https://example.test/' });
  const { document, Event, MouseEvent } = dom.window;
  const host = document.getElementById('seat');
  const state = { comments: comments.slice(), revision: 1 };
  const calls = [];
  const notifications = streams.map((stream, index) => {
    const card = JSON.parse(JSON.stringify(CARD));
    card.card.report = { ...card.card.report, stream_id: stream, asset_id: asset };
    return { notification_id: `notice-report-${index}`, producer: 'agent_question.v1', state: 'open', title: card.title, body: card.body,
      actions: [{ kind: 'yes_no' }], question: { question_id: `q-report-${index}`, producer_stream_id: stream, response_mode: card.response_mode,
        options: card.options, state: 'open', allow_custom: true, card: card.card } };
  });
  let shown = null;
  const control = createQuestions({
    document, notifications, storage: null, dictation: { supported: () => false },
    report: { open: key => { shown = key; return host; }, showing: () => shown, retitle() {}, close() {} },
    cc: {
      assetGet: async () => ({ ok: true, asset: { asset_id: asset, title: REPORT.title, body: published, revision: state.revision } }),
      assetCommentsList: async () => ({ ok: true, comments: state.comments.slice() }),
      assetCommentAdd: async args => { calls.push(['add', args]); return refuseAdd ? { ok: false, error: refuseAdd } : { ok: true }; },
      assetCommentEdit: async args => { calls.push(['edit', args]); return { ok: true }; },
    },
  });
  t.after(() => { control.dispose(); dom.window.close(); });
  control.mountCard(document.getElementById('card'), { onClose: () => {} });
  const openCard = async index => {
    document.querySelector('#card .nq-back')?.click();
    document.querySelectorAll('#card .nq-row')[index].click();
    document.querySelector('#card .nq-report-tile').click();
    await flush();
  };
  if (streams.length === 1) await openCard(0);
  const $ = selector => host.querySelector(selector);
  const block = id => $(`.slot-asset-report-block[data-block-id="${id}"]`);
  const body = id => block(id).querySelector('.slot-asset-report-block-body');
  const pin = id => block(id).querySelector('.slot-asset-report-comment-pin');
  const type = (field, value) => { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); };
  const select = (from, start, to, end) => {
    const range = document.createRange();
    range.setStart(from, start); range.setEnd(to, end);
    document.getSelection().removeAllRanges(); document.getSelection().addRange(range);
    return document.getSelection().toString();
  };
  const changed = async () => {
    control.assetFrame({ type: 'asset.update', session_key: { stream_id: STREAM }, asset_id: asset, revision: state.revision });
    await flush();
  };
  return { asset, openCard, document, MouseEvent, host, state, calls, $, block, body, pin, type, select, changed };
}

test('the report draws its parts, names what it cannot draw, and keeps script-bearing strings as text', async t => {
  const s = await openReport(t);
  const root = s.$('.slot-asset-report');
  assert.equal(root.querySelector('h1').textContent, 'Slice report');
  const chip = id => root.querySelector(`#${id} .slot-asset-report-section-head .slot-asset-report-chip-status`);
  assert.ok(chip('moves').classList.contains('slot-asset-report-chip-status-ok'));
  assert.ok(chip('stuck').classList.contains('slot-asset-report-chip-status-stop'));
  assert.equal(root.querySelector('.slot-asset-report-chip-glyph-epic').textContent, '◆');
  assert.match(root.querySelector('.slot-asset-report-chip-kind-epic').textContent, /lead_lock/);
  assert.equal(root.querySelector('.slot-asset-report-table-wrap th').textContent, 'Item');
  assert.match(root.querySelector('.slot-asset-report-callout-title').textContent, /Watch/);
  assert.match(root.textContent, /Unsupported block type: timeline/);
  assert.match(root.textContent, /Unsupported run type: sparkline/);

  assert.equal(root.querySelector('script, img'), null);
  assert.match(root.textContent, /<script>window\.broken=1<\/script>/);
  assert.match(root.querySelector('#moves h2').textContent, /<img src=x/);
  assert.deepEqual([...root.querySelectorAll('.slot-asset-report-block a')].map(a => a.getAttribute('href')), ['https://example.test/path']);
  const press = new s.MouseEvent('click', { bubbles: true, cancelable: true });
  root.querySelector('a[href="https://example.test/path"]').dispatchEvent(press);
  assert.equal(press.defaultPrevented, true, 'the page does not navigate itself');
});

test('a section folds, and a status filter leaves only its sections', async t => {
  const s = await openReport(t);
  s.$('#moves .slot-asset-report-section-head').click();
  assert.ok(s.$('#moves').classList.contains('is-collapsed'));
  assert.equal(s.$('#moves .slot-asset-report-section-body'), null);
  const pills = () => [...s.host.querySelectorAll('.slot-asset-report-pill')];
  assert.equal(pills().length, 3, 'All, Dispatched and Stalled');
  pills().find(pill => /Stalled/.test(pill.textContent)).click();
  assert.equal(s.$('#moves'), null);
  assert.ok(s.$('#stuck'));
});

test('selected report text survives the release press, within one part and across two', async t => {
  const s = await openReport(t, { comments: [comment('c1', 'b1', 'Note one'), comment('c2', 'b2', 'Note two')] });
  const first = s.body('b1').querySelector('p').firstChild;
  const second = s.body('b2').querySelector('p').firstChild;
  for (const [target, from, start, to, end] of [['b1', first, 0, first, 20], ['b2', first, 5, second, 12]]) {
    const chosen = s.select(from, start, to, end);
    assert.ok(chosen.length >= 12);
    s.body(target).click();
    assert.equal(s.document.getSelection().toString(), chosen);
    assert.equal(from.isConnected && to.isConnected, true);
    assert.equal(s.$('.slot-asset-report-panel.is-open'), null);
  }
  s.document.getSelection().removeAllRanges();
  s.body('b1').click();
  assert.ok(s.$('.slot-asset-report-panel.is-open'), 'a plain press on a commented part opens it');
});

test('a comment made elsewhere updates the open report without moving the reader; a new publication starts clean', async t => {
  const s = await openReport(t);
  const passage = s.body('b1').querySelector('p').firstChild;
  const chosen = s.select(passage, 0, passage, 20);
  s.state.comments = [comment('far', 'b1', 'from the phone')];
  await s.changed();
  assert.equal(s.pin('b1').textContent, '1');
  assert.equal(passage.isConnected, true);
  assert.equal(s.document.getSelection().toString(), chosen);

  s.document.getSelection().removeAllRanges();
  s.pin('b2').click();
  const field = s.$('.slot-asset-report-comment-input');
  s.type(field, 'Unsent note');
  field.focus();
  field.setSelectionRange(2, 6);
  s.state.comments = [...s.state.comments, comment('far2', 'b3', 'another')];
  await s.changed();
  const redrawn = s.$('.slot-asset-report-comment-input');
  assert.equal(s.pin('b3').textContent, '1');
  assert.equal(redrawn.value, 'Unsent note');
  assert.equal(s.document.activeElement, redrawn);
  assert.deepEqual([redrawn.selectionStart, redrawn.selectionEnd], [2, 6]);

  s.state.comments = [];
  s.state.revision = 2;
  await s.changed();
  assert.equal(s.pin('b1').textContent, '+');
  assert.equal(s.pin('b3').textContent, '+');
});

test('a comment is edited from its part; a refused new comment says why and keeps the words', async t => {
  const s = await openReport(t, { comments: [comment('c1', 'b1', 'Original')], refuseAdd: 'comment_anchor_invalid' });
  s.pin('b1').click();
  s.$('.slot-asset-report-comment-actions [aria-label="Edit"]').click();
  assert.equal(s.$('.slot-asset-report-comment-input').value, 'Original');
  s.type(s.$('.slot-asset-report-comment-input'), 'Edited');
  s.$('.slot-asset-report-comment-submit').click();
  await flush();
  assert.deepEqual(s.calls, [['edit', { stream_id: STREAM, asset_id: s.asset, comment_id: 'c1', body: 'Edited' }]]);

  s.pin('b2').click();
  s.type(s.$('.slot-asset-report-comment-input'), 'Keep these words');
  s.$('.slot-asset-report-comment-submit').click();
  await flush();
  assert.equal(s.calls[1][1].block_id, 'b2');
  assert.equal(s.$('.slot-asset-report-action-error').textContent, 'comment_anchor_invalid');
  assert.equal(s.$('.slot-asset-report-comment-input').value, 'Keep these words');
});

test('a report body that is not readable JSON is shown as the text it is', async t => {
  const body = '<img src=x onerror=alert(1)> {broken';
  const s = await openReport(t, { body });
  assert.match(s.$('.slot-asset-report-banner').textContent, /could not be parsed/);
  assert.equal(s.$('.slot-asset-raw-json-fallback pre').textContent, body);
  assert.equal(s.$('img'), null);
});

test('reports of two chats that share an asset id keep their own folds', async t => {
  const s = await openReport(t, { streams: [STREAM, 'fixture:v2-other'] });
  const folded = () => s.$('#moves').classList.contains('is-collapsed');
  await s.openCard(0);
  s.$('#moves .slot-asset-report-section-head').click();
  assert.equal(folded(), true);
  await s.openCard(1);
  assert.equal(folded(), false, 'the other chat has its own report');
  await s.openCard(0);
  assert.equal(folded(), true, 'and the first keeps what the reader folded');
});
