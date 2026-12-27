#!/usr/bin/env node
'use strict';
// Browser half of own_assistant_bootstrap_gate.py on the current app at /.
const { headlessChromeArgs, localChromeEnv } = require('./lib/local_chrome.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const cdp = require('./lib/cdp');
const { getFreePort } = require('./lib/disposable_web_daemon_config');
const { ownAssistant } = require('./lib/real_page_own_assistant');
const ROOT = path.resolve(__dirname, '../..');
const out = path.resolve(process.argv[2]);

const { pin } = require('./lib/daemon_checkout');

async function main() {
  let web, browser, page;
  try {
    const receipt = JSON.parse(fs.readFileSync(path.join(out, 'work/assistant-receipt.json')));
    const config = path.join(out, 'work/assistant-client.cjs');
    process.env.PENTACLE_CONFIG = config;
    web = await require(path.join(ROOT, 'server')).main(['--profile', config, '--bind', '127.0.0.1', '--port', '0']);
    const url = new URL('/', web.url).href;
    const debugPort = await getFreePort();
    browser = spawn(process.env.PENTACLE_TEST_BROWSER, [...headlessChromeArgs(), '--disable-gpu', '--window-size=1600,1000',
      `--user-data-dir=${path.join(out, 'browser-profile')}`, `--remote-debugging-port=${debugPort}`, url], { stdio: 'ignore', env: localChromeEnv(out) });
    page = await cdp.connect(debugPort, { timeoutMs: 15000 });
    await page.waitFor(`!!document.querySelector('.next-app') && window.cc.getChatStreamState().then(s => s.connected && s.runtime_sha === '${pin.commit}')`,
      { timeoutMs: 15000, label: 'the current app, connected' });
    const failed = [];
    const report = { ok: (name, value, detail) => { console.log(`${value ? 'ok' : 'FAIL'} ${name}`); if (!value) failed.push({ name, detail }); } };
    const proof = await ownAssistant({ session: page, report, url, timeoutMs: 15000, receipt });
    if (failed.length) throw new Error(JSON.stringify(failed));
    await page.screenshot(path.join(out, 'reply.png'));
    const servedAssets = await page.eval(`(async()=>{const out={};for(const file of ['next/bundle.js','next/chat_core.bundle.js','next/style.css']){
      const response=await fetch('/'+file,{cache:'no-store'});if(!response.ok)throw new Error('asset unavailable: '+file);
      const digest=await crypto.subtle.digest('SHA-256',await response.arrayBuffer());
      out[file]=Array.from(new Uint8Array(digest)).map(byte=>byte.toString(16).padStart(2,'0')).join('');}return out})()`);
    fs.writeFileSync(path.join(out, 'browser-proof.json'), JSON.stringify({ ...proof, visibleName: proof.name,
      browserPid: browser.pid, webPort: web.port, servedAssets }, null, 2));
  } catch (error) {
    try { await page?.screenshot(path.join(out, 'own-assistant-error.png')); } catch {}
    throw error;
  } finally {
    if (page) {
      try { page.ws.send(JSON.stringify({ id: 2147483647, method: 'Browser.close' })); } catch {}
      page.close();
    }
    if (browser) {
      if (!page) browser.kill('SIGTERM');
      await new Promise(resolve => { if (browser.exitCode !== null || browser.signalCode) return resolve();
        const timer = setTimeout(() => browser.kill('SIGKILL'), 3000);
        browser.once('exit', () => { clearTimeout(timer); resolve(); }); });
    }
    await web?.close();
    fs.writeFileSync(path.join(out, 'browser-cleanup.json'), JSON.stringify({ browserStopped: !browser || browser.exitCode !== null || !!browser.signalCode, webClosed: true }));
  }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
