'use strict';
// Opens the page of thread_opening_page.js in a real browser and reads what each painted frame showed.
const assert = require('node:assert/strict');
const path = require('node:path');
const { headlessChromeArgs } = require('../e2e/lib/local_chrome.cjs');

const root = path.join(__dirname, '../..');
const CHAT = 'Thread with a chat', RECORD = 'Thread from the record';
// Rows, linked messages, lines and question cards of the two threads.
const FULL = { [CHAT]: [34, 4, 3, 1], [RECORD]: [30, 0, 3, 1] };
const parts = frame => [frame.rows, frame.linked, frame.lines, frame.questions];
const withMessages = frames => frames.filter(frame => frame.rows);

// One browser for all parts of a test, and a new page for each.
async function openings(t) {
  const { chromium } = require('playwright');
  const script = (await require('esbuild').build({ entryPoints: [path.join(__dirname, 'thread_opening_page.js')], bundle: true, write: false,
    platform: 'browser', format: 'iife', define: { TERMINAL_SCRIPT: '""', TERMINAL_STYLE: '""' }, plugins: [{ name: 'no-network-bridge', setup(build) {
      build.onResolve({ filter: /^\.\.\/web_cc$/ }, () => ({ path: 'bridge', namespace: 'mock' }));
      build.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'module.exports = { installWebCc() {} };' }));
    } }] })).outputFiles[0].text;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PENTACLE_CHROME || undefined,
    args: headlessChromeArgs([], { playwright: true }) });
  t.after(() => browser.close());

  return async function open(t, width = 1280) {
    const context = await browser.newContext({ viewport: { width, height: 820 }, serviceWorkers: 'block' });
    t.after(() => context.close());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await context.route('**/*', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/next/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/next/report.css"><link rel="stylesheet" href="/next/style.css"><main id="app"></main>' });
      if (pathname === '/api/designs') return route.fulfill({ json: { designs: [] } });
      if (/^\/next\/(style\.css|report\.css|fonts\/[\w.-]+\.woff2)$/.test(pathname)) return route.fulfill({ path: path.join(root, 'renderer', pathname) });
      return route.abort();
    });
    await page.goto('https://fixture.invalid/next/?delay=25');
    await page.addScriptTag({ content: script });
    await page.locator('[aria-label=Threads]').first().waitFor();
    await page.waitForTimeout(400);
    const shown = () => page.evaluate(() => window.proof.marks.at(-1));
    return { page, errors, shown,
      scroller: () => page.locator('.chat-card:not([hidden]) :is(.threads-history,.thread):visible').last(),
      box: () => page.locator('.chat-card:not([hidden]):not([data-pane=assistant]) [data-next-message]:visible').last(),
      async choose(title, slow = {}) {
        await page.locator('[aria-label=Threads]').first().click();
        const row = page.locator('.popover .threads-row', { hasText: title }); await row.waitFor();
        await page.evaluate(([slow, title]) => { for (const key of Object.keys(window.slow)) delete window.slow[key];
          Object.assign(window.slow, slow); window.record(title); }, [slow, title]);
        await row.click();
      },
      // Every frame from the click until nothing has changed for a while.
      async frames(title) {
        for (let last = '', end = Date.now() + 15000; ;) {
          await page.waitForTimeout(300);
          const { marks, reads, scopes } = await page.evaluate(() => JSON.parse(JSON.stringify(window.proof)));
          // Until the new thread is painted, the frames still show the one before.
          const from = marks.findIndex(mark => !mark.rows || mark.rows === FULL[title][0]);
          // An answer is painted a moment after it came, so it has to be older than one look as well.
          const answered = reads.filter(read => read.answered).length, seen = [marks.length, reads.length, answered, scopes || 0].join();
          const settled = seen === last && !scopes && reads.length && answered === reads.length;
          if (settled && from >= 0) return { frames: marks.slice(from), reads };
          assert.ok(Date.now() < end, title + ' did not settle in 15 seconds, still open: ' + (reads.filter(read => !read.answered).map(read => read.name).concat(scopes ? 'account' : []).join(', ') || 'no read') + ', on the screen: ' + JSON.stringify(marks.at(-1)));
          last = seen;
        }
      },
    };
  };
}

module.exports = { CHAT, RECORD, FULL, parts, withMessages, openings };
