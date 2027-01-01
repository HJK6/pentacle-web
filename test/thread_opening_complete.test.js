'use strict';
// What a thread shows in each painted frame while it opens. Places and heights exist only in a real browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { headlessChromeArgs } = require('./e2e/lib/local_chrome.cjs');

const root = path.join(__dirname, '..');
const CHAT = 'Thread with a chat', RECORD = 'Thread from the record';
// Rows, linked messages, lines and question cards of the two threads.
const FULL = { [CHAT]: [34, 4, 3, 1], [RECORD]: [30, 0, 3, 1] };
const parts = frame => [frame.rows, frame.linked, frame.lines, frame.questions];
const withMessages = frames => frames.filter(frame => frame.rows);

test('a thread opens complete', async t => {
  const { chromium } = require('playwright');
  const script = (await require('esbuild').build({ entryPoints: [path.join(__dirname, 'fixtures/thread_opening_page.js')], bundle: true, write: false,
    platform: 'browser', format: 'iife', define: { TERMINAL_SCRIPT: '""', TERMINAL_STYLE: '""' }, plugins: [{ name: 'no-network-bridge', setup(build) {
      build.onResolve({ filter: /^\.\.\/web_cc$/ }, () => ({ path: 'bridge', namespace: 'mock' }));
      build.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'module.exports = { installWebCc() {} };' }));
    } }] })).outputFiles[0].text;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PENTACLE_CHROME || undefined,
    args: headlessChromeArgs([], { playwright: true }) });
  t.after(() => browser.close());

  async function open(t, width = 1280) {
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
        for (let last = -1; ;) {
          await page.waitForTimeout(300);
          const { marks, reads, scopes } = await page.evaluate(() => JSON.parse(JSON.stringify(window.proof)));
          // Until the new thread is painted, the frames still show the one before.
          const from = marks.findIndex(mark => !mark.rows || mark.rows === FULL[title][0]);
          const settled = marks.length === last && !scopes && reads.length && reads.every(read => read.answered);
          if (settled && from >= 0) return { frames: marks.slice(from), reads };
          last = marks.length;
        }
      },
    };
  }

  for (const title of [CHAT, RECORD]) await t.test(title + ' opens in one step and opens again as it was', async t => {
    const other = title === CHAT ? RECORD : CHAT, view = await open(t);
    await view.choose(title);
    const first = await view.frames(title), messages = withMessages(first.frames);
    assert.deepEqual(parts(messages[0]), FULL[title], 'the first messages bring everything');
    assert.deepEqual(messages.map(frame => [frame.anchorY, frame.bottom]), [[messages[0].anchorY, 0]], 'and nothing moves after that');
    assert.equal(first.reads.filter(read => read.name === 'thread details').length, 1, 'the details are read once');
    await view.choose(other); await view.frames(other);
    await view.choose(title);
    const again = await view.frames(title);
    assert.deepEqual(parts(again.frames[0]), FULL[title], 'the first frame is complete');
    assert.equal(again.frames[0].box || title === RECORD, true, 'the box of the chat takes words at once');
    assert.deepEqual([...new Set(again.frames.map(frame => `${frame.anchorY} ${frame.bottom}`))], [`${messages[0].anchorY} 0`], 'the reader at the end is never moved');
    assert.equal(again.reads.filter(read => read.name === 'thread details').length, 1);
    assert.deepEqual(view.errors, []);
  });

  for (const [title, late] of [[CHAT, 'objective, decisions, checks'], [RECORD, 'one question']])
    await t.test('messages do not wait long for ' + late, async t => {
      const view = await open(t);
      await view.choose(title, { [late]: 80 });
      const { frames } = await view.frames(title), messages = withMessages(frames);
      assert.notDeepEqual(parts(messages[0]), FULL[title]);
      assert.ok(messages[0].at < 1000 + frames[0].at + 1000, 'the messages came first');
      assert.deepEqual(parts(messages.at(-1)), FULL[title]);
      assert.deepEqual(messages.map(frame => frame.bottom).filter(Boolean), [], 'the end stays in view when the rest arrives');
    });

  for (const gone of [{ lead_qualifies: false }, { chat: null }]) await t.test('a thread without its agent opens with its messages: ' + JSON.stringify(gone), async t => {
    const view = await open(t);
    await view.page.evaluate(gone => { const show = window.cc.threadShow; window.cc.threadShow = async (...args) => ({ ...await show(...args), ...gone }); }, gone);
    await view.choose(CHAT);
    await view.page.waitForFunction(() => window.proof.marks.at(-1)?.rows === 30, null, { timeout: 5000 });
    await view.page.waitForTimeout(300);
    assert.deepEqual(parts(await view.shown()), [30, 0, 3, 1]);
  });

  for (const width of [1280, 390]) await t.test('the message box has its room before it can take words, ' + width + ' px', async t => {
    const view = await open(t, width);
    await view.choose(RECORD, { account: 10 });
    await view.box().waitFor();
    const { frames } = await view.frames(RECORD), messages = withMessages(frames);
    assert.deepEqual([messages[0].box, messages.at(-1).box], [false, true], 'the messages do not wait for the box');
    assert.deepEqual([...new Set(messages.map(frame => `${frame.anchorY} ${frame.bottom}`))], [`${messages[0].anchorY} 0`], 'and do not move when it comes');
    assert.equal(await view.page.locator('.threads-compose:visible').count(), 1, 'one box is left');
    assert.deepEqual(view.errors, []);
  });

  await t.test('Reply takes no room of its own in the line of a thread', async t => {
    const { page } = await open(t);
    const heights = await page.evaluate(() => {
      const label = { id: 'thr-a', title: 'Report for spring', mark: 'M2 2h4', hue: 'blue' }, host = document.createElement('div');
      host.className = 'thread'; document.body.append(host);
      return [[null, false], [{ text: 'An earlier message', sourceKey: 'k' }, false], [null, true], [{ text: 'An earlier message', sourceKey: 'k' }, true]].map(([quote, handover]) =>
        [false, true].map(writable => {
          host.innerHTML = window.PentacleChatView.renderAssistantThreadReply({ ...label, writable }, quote, 'Done.', 'message', handover);
          return host.firstElementChild.getBoundingClientRect().height;
        }));
    });
    for (const [without, withReply] of heights) { assert.ok(without > 0); assert.equal(withReply, without); }
  });

  await t.test('a reader further up comes back to the same place', async t => {
    const view = await open(t), places = {};
    for (const title of [CHAT, RECORD]) {
      await view.choose(title); await view.frames(title);
      await view.scroller().hover(); await view.page.mouse.wheel(0, -700); await view.page.waitForTimeout(300);
      places[title] = await view.shown();
      assert.ok(places[title].bottom > 300);
    }
    for (const title of [CHAT, RECORD]) {
      await view.choose(title);
      const { frames } = await view.frames(title), place = places[title].anchorY;
      assert.ok(frames.every(frame => Math.abs(frame.anchorY - place) <= 1), JSON.stringify([place, frames.map(frame => frame.anchorY)]));
    }
  });

  await t.test('a long draft stands at its full height when its thread opens again', async t => {
    const view = await open(t), height = () => view.box().evaluate(node => node.getBoundingClientRect().height);
    await view.choose(RECORD); await view.frames(RECORD); await view.box().waitFor();
    await view.box().fill('One\nTwo\nThree\nFour'); await view.page.waitForTimeout(400);
    const before = await height(); assert.ok(before > 60);
    await view.choose(CHAT); await view.frames(CHAT);
    await view.choose(RECORD); await view.frames(RECORD); await view.box().waitFor();
    assert.equal(await view.box().inputValue(), 'One\nTwo\nThree\nFour');
    assert.equal(await height(), before);
  });

  await t.test('a refusal empties a thread that stood complete', async t => {
    const view = await open(t);
    for (const title of [CHAT, RECORD]) { await view.choose(title); await view.frames(title); }
    for (const title of [CHAT, RECORD]) {
      await view.choose(title, { 'thread details': 'refused' });
      const { frames } = await view.frames(title), last = frames.at(-1);
      assert.deepEqual([...parts(last), last.box], [0, 0, 0, 0, false]);
      assert.doesNotMatch(await view.page.locator('#app').innerText(), /Original idea|Note 28|Send it today|second draft/);
    }
  });

  await t.test('words typed while the thread is still confirmed stay in the box', async t => {
    const view = await open(t);
    await view.choose(CHAT); await view.frames(CHAT);
    await view.box().fill('First words');
    await view.choose(RECORD); await view.frames(RECORD);
    await view.choose(CHAT, { 'thread details': 16 });
    await view.box().press('End'); await view.box().pressSequentially(' and more', { delay: 30 });
    await view.frames(CHAT);
    assert.equal(await view.box().inputValue(), 'First words and more');
    await view.choose(RECORD); await view.frames(RECORD); await view.choose(CHAT); await view.frames(CHAT);
    assert.equal(await view.box().inputValue(), 'First words and more');
  });
});
