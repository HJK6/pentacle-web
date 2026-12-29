'use strict';
// Layout needs a real engine: PENTACLE_TEST_REAL_CHROME=1 node --test test/message_summary_layout.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '../renderer/next/style.css'), 'utf8').replace(/@font-face\{[^}]*\}/g, '');

function view() {
  return require('esbuild').buildSync({ entryPoints: [path.join(__dirname, '../renderer/src/shared_transcript_view.ts')],
    bundle: true, format: 'iife', globalName: 'chatView', write: false }).outputFiles[0].text;
}

test('a summarized bubble keeps its top, its icon beside it and in view', { skip: !process.env.PENTACLE_TEST_REAL_CHROME }, async t => {
  const { chromium } = require('playwright');
  const { headlessChromeArgs } = require('./e2e/lib/chrome_launch.cjs');
  const browser = await chromium.launch({ headless: true, args: headlessChromeArgs([], { playwright: true }) });
  t.after(() => browser.close());
  for (const [width, height] of [[1280, 700], [390, 760]]) {
    for (const replies of [30, 0]) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.setContent(`<style>${css}</style><div class="thread" style="height:${height}px"><div class="thread-inner"></div></div>`);
      await page.addScriptTag({ content: view() });
      await page.evaluate(replies => {
        const user = { id: 'long', timestampLabel: '', label: '', tone: 'user', provider: 'claude', source: '', kind: 'USER', isUser: true,
          eventCase: 'user-message', displayRule: 'bubble:user', text: 'What I said, at length. '.repeat(400),
          summary: { text: 'First point of it.\nSecond point of it.', revision: 1 } };
        const reply = index => ({ ...user, id: 'reply-' + index, tone: 'assistant', isUser: false, kind: 'ASSIST', summary: undefined,
          displayRule: 'bubble:assistant', eventCase: 'assistant-message', text: 'A later reply ' + index });
        window.chatView.replaceTranscriptHtml(document.querySelector('.thread-inner'), '<button type="button" hidden>Show earlier messages</button>'
          + window.chatView.renderTranscriptTimelineHtml(
            { streamId: 'fixture', transcriptItems: [user, ...Array.from({ length: replies }, (_, index) => reply(index))] }));
        if (replies) document.querySelector('article.is-summarized').scrollIntoView();
      }, replies);
      const measure = () => page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
        return { row: box('article.is-summarized'), flip: box('[data-summary-flip]'), body: box('.slot-chat-summary-bubble'),
          tag: box('.slot-chat-summary-tag'), pane: box('.thread'),
          inset: parseFloat(getComputedStyle(document.querySelector('.thread')).paddingBottom) };
      });
      const where = `${width}px, ${replies} replies`;
      const closed = await measure();
      assert.ok(closed.flip.right <= closed.body.left, `${where}: icon beside the bubble`);
      assert.ok(Math.abs(closed.flip.bottom - closed.body.bottom) <= 1, `${where}: icon on the lower edge`);
      assert.ok(closed.tag.top >= closed.body.bottom && Math.abs(closed.tag.right - closed.body.right) <= 1, `${where}: word under the outer edge`);
      await page.click('[data-summary-flip]');
      const open = await measure();
      assert.ok(Math.abs(open.row.top - closed.row.top) <= 1, `${where}: top moved ${closed.row.top} -> ${open.row.top}`);
      assert.ok(open.body.bottom > open.pane.bottom, `${where}: the fixture is taller than the screen`);
      assert.ok(Math.abs(open.pane.bottom - open.inset - 6 - open.flip.bottom) <= 1, `${where}: icon stays at the visible lower edge`);
      await page.click('[data-summary-flip]');
      const again = await measure();
      assert.ok(Math.abs(again.row.height - closed.row.height) <= 1, `${where}: summary returns`);
      await page.close();
    }
  }
});

test('short and scrolling transcripts share both composer edges without a reserved scrollbar',
  { skip: !process.env.PENTACLE_TEST_REAL_CHROME }, async t => {
    const { chromium } = require('playwright');
    const { headlessChromeArgs } = require('./e2e/lib/chrome_launch.cjs');
    const browser = await chromium.launch({ headless: true, args: headlessChromeArgs([], { playwright: true }) });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const chat = '<div class="thread"><div class="thread-inner">Message</div></div>'
      + '<div class="composer-host"><div class="next-composer">Reply</div></div>';
    await page.setContent('<style>' + css + '</style><div class="pane">' + chat + '</div>'
      + '<section class="card chat-card thread-card"><div class="threads-detail">' + chat + '</div></section>');
    for (const width of [768, 600, 599, 390]) {
      await page.setViewportSize({ width, height: 800 });
      for (const overflow of [false, true]) {
        const edges = await page.evaluate(overflow => [...document.querySelectorAll('.thread')].map(thread => {
          thread.style.cssText = 'flex:none;height:140px;scrollbar-width:none';
          const inner = thread.querySelector('.thread-inner');
          inner.style.height = overflow ? '500px' : '';
          const box = inner.getBoundingClientRect();
          const composer = thread.parentElement.querySelector('.next-composer').getBoundingClientRect();
          thread.scrollTop = 40;
          return { pane: thread.parentElement.className, left: box.left - composer.left, right: box.right - composer.right,
            scroll: thread.scrollTop, width: box.width };
        }), overflow);
        for (const edge of edges) {
          const where = width + 'px ' + JSON.stringify(edge);
          assert.ok(edge.width > 0 && Math.abs(edge.left) <= 1 && Math.abs(edge.right) <= 1, where);
          assert.equal(edge.scroll, overflow ? 40 : 0, where);
        }
      }
    }
  });
