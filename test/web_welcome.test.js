'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { chromium } = require('playwright');
const { withProfileHost, temp, writeProfile } = require('./fixtures/identity_host.cjs');
const { headlessChromeArgs } = require('./e2e/lib/local_chrome.cjs');

test('the browser classifies the daemon welcome through the live host bridge', async t => {
  const daemon = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(daemon, 'listening');
  t.after(() => new Promise(resolve => daemon.close(resolve)));
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PENTACLE_CHROME || undefined,
    args: headlessChromeArgs([], { playwright: true }) });
  t.after(() => browser.close());
  let range, hellos;
  daemon.on('connection', socket => {
    socket.send(JSON.stringify({ type: 'welcome', ...range }));
    socket.on('message', raw => {
      const frame = JSON.parse(raw);
      if (frame.type !== 'hello') return;
      hellos++;
      assert.equal(frame.token, 'synthetic-welcome');
      assert.equal(Object.hasOwn(frame, 'protocol_version'), false);
      socket.send(JSON.stringify({ type: 'snapshot', sessions: [], events: [] }));
    });
  });
  for (const [min, max, error, notice] of [
    [3, 3, 'app_too_old', 'Update Pentacle Web.'],
    [1, 1, 'daemon_too_old', 'Update the daemon.'],
    [2, undefined, 'operator_auth_v2_required', ''],
    [undefined, undefined, null, ''],
    [2, 3, null, ''],
  ]) {
    // Each host owns a process-lifetime client. Closing it destroys that instance.
    delete require.cache[require.resolve("../server/index.js")];
    delete require.cache[require.resolve("../main/chat_stream_client")];
    range = { min_protocol_version: min, max_protocol_version: max };
    hellos = 0;
    const profile = writeProfile(temp(t), {
      chatStream: { url: 'ws://127.0.0.1:' + daemon.address().port, token: 'synthetic-welcome' },
    });
    await withProfileHost(profile, [], async ({ port }) => {
      const page = await browser.newPage();
      try {
        await page.goto('http://127.0.0.1:' + port + '/');
        await page.waitForFunction(async expected => {
          const state = await window.cc?.getChatStreamState();
          return expected ? state?.error === expected : state?.connected;
        }, error, { timeout: 5000 });
        const banner = page.locator('.version-notice');
        await banner.waitFor({ state: notice ? 'visible' : 'hidden', timeout: 3000 });
        const copy = await banner.textContent();
        if (notice) assert.ok(copy.endsWith(notice), copy);
        else assert.equal(copy, '');
        assert.equal(await banner.isVisible(), Boolean(notice));
        assert.equal(hellos, error ? 0 : 1);
      } finally { await page.close(); }
    });
  }
});
