'use strict';
// A press begins on one button and ends on another only in a real browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { headlessChromeArgs } = require('./e2e/lib/local_chrome.cjs');

test('a press that began on one change never reaches the next one', async t => {
  const { chromium } = require('playwright');
  const script = require('esbuild').buildSync({ entryPoints: [path.join(__dirname, '../renderer/next/replace_view.js')],
    bundle: true, format: 'iife', globalName: 'replaceView', write: false }).outputFiles[0].text;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PENTACLE_CHROME || undefined,
    args: headlessChromeArgs([], { playwright: true }) });
  t.after(() => browser.close());
  for (const name of ['again', 'dismiss']) for (const press of ['Space', 'mouse']) for (const other of [false, true]) {
    const page = await browser.newPage();
    await page.setContent('<div id="card"><div id="head"><div class="thread-options-menu"></div></div><div id="composer"></div></div>');
    await page.addScriptTag({ content: script });
    await page.evaluate(() => {
      const $ = selector => document.querySelector(selector), sent = window.sent = [];
      const view = window.replaceView.mountReplaceView({ card: $('#card'), head: $('#head'), composer: $('#composer') });
      window.show = id => view.update({ id: 'thread', canStart: true,
        op: { id, state: 'failed', name: 'Astra', again: () => sent.push('again ' + id), dismiss: () => sent.push('dismiss ' + id) } });
      window.show('first');
    });
    const button = page.locator('.thread-replace-' + name);
    if (press === 'mouse') { await button.hover(); await page.mouse.down(); } else { await button.focus(); await page.keyboard.down(press); }
    await page.evaluate(id => window.show(id), other ? 'other' : 'first');
    if (press === 'mouse') await page.mouse.up();
    else { await page.keyboard.down(press); await page.keyboard.up(press); } // A held key repeats.
    assert.deepEqual(await page.evaluate(() => window.sent), other ? [] : [name + ' first'], `${name}, ${press}, ${other}`);
    await button.click();
    assert.equal((await page.evaluate(() => window.sent)).pop(), `${name} ${other ? 'other' : 'first'}`);
    await page.close();
  }
});
