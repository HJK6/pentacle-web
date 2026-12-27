'use strict';

// Drive one real Web document through the disposable desktop-release-test.py fixture.
// The parent sends a checkpoint only after its host transaction has completed.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { X509Certificate, createHash } = require('node:crypto');
const { installLinkedChatFixture } = require('../test/e2e/lib/next_linked_chat');

const checkpoints = ['initial', 'switched', 'restarted', 'restored'];
const previousBuild = 'a'.repeat(40);
const retainedStream = 'local:release-probe';
const sendStream = 'local:release-send';
const sendText = 'Synthetic rehearsal request';
const retainedRows = [[1, 'ASSIST_TEXT', 'Synthetic retained history']];
const sendRows = [[2, 'USER', sendText], [3, 'ASSIST_TEXT', 'Synthetic rehearsal reply']];
const browserWait = { polling: 200, timeout: 9000 };
let proofStage = 'startup';

function chatPane(streamId) {
  // The desktop layout can put the second open stream in either chat seat.
  return ':is([data-pane="chat"], [data-pane="chat2"]):not([hidden])' +
    ':has(.thread-inner[data-stream-id=' + JSON.stringify(streamId) + '])';
}

async function freshConnection(page, original, origin, epoch, build) {
  const proof = await page.waitForFunction(async ({ original, origin, epoch, build, streams }) => {
    if (document !== original || location.origin !== origin ||
        document.querySelector('form[action="/login"]')) throw new Error('document');
    if (!document.querySelector('.next-app') || document.querySelector('.web-page-lock')) return false;
    const cc = window.cc;
    const before = cc?.webConnectionState?.();
    if (!before?.open || !Number.isSafeInteger(before.epoch) || before.epoch <= epoch) return false;
    // Ask the host directly. A retained transcript alone could have come from the old epoch.
    let state;
    try { state = await cc.getChatStreamState(); } catch { return false; }
    const after = cc.webConnectionState();
    if (!after.open || after.epoch !== before.epoch || state?.connected !== true ||
        state.runtime_sha !== 'c'.repeat(40) || state.build_sha !== build ||
        !streams.every(id => state.sessions?.some(row => row.stream_id === id))) return false;
    return after.epoch;
  }, { original, origin, epoch, build, streams: [retainedStream, sendStream] },
  { polling: 200, timeout: 30000 });
  try {
    return await proof.jsonValue();
  } finally {
    await proof.dispose();
  }
}

async function openChat(page, streamId) {
  await page.waitForFunction(id =>
    window.PentacleChatStore?.getState().sessions.some(row => row.stream_id === id), streamId, browserWait);
  // Reuse the browser gate's read-side fixture to open the real Questions
  // chat link. The send and history still cross the browser and host bridge.
  const pane = page.locator(chatPane(streamId));
  if (!await pane.isVisible()) await page.evaluate(id => window.__fixtureOpenLinkedChat(id), streamId);
  await pane.waitFor({ state: 'visible' });
  return pane;
}

async function renderedHistory(page, streamId, expected) {
  await page.waitForFunction(({ selector, streamId, expected }) => {
    const pane = document.querySelector(selector);
    if (!pane) return false;
    const events = window.PentacleChatStore.getState().events
      .filter(event => event.stream_id === streamId && ['USER', 'ASSIST_TEXT'].includes(event.kind));
    if (events.length !== expected.length) return false;
    const rows = [...pane.querySelectorAll('article.slot-chat-row')];
    return expected.every(([seq, kind, text], i) => {
      const event = events[i];
      return event.daemon_seq === seq && event.message_id === 'rehearsal-' + seq &&
        event.kind === kind && event.text === text &&
        (kind !== 'USER' || (typeof event.request_id === 'string' && event.request_id &&
          typeof event.optimistic_id === 'string' && event.optimistic_id &&
          event.receipt_id === 'rehearsal-send-receipt')) &&
        rows.filter(row => row.textContent.includes(text)).length === 1;
    });
  }, { selector: chatPane(streamId), streamId, expected }, browserWait);
}

async function readHistory(page, streamId, expected) {
  await openChat(page, streamId);
  const read = await page.evaluate(id =>
    window.cc.requestStreamEvents({ streamId: id, limit: 8 }), streamId);
  if (read?.ok !== true || read.stream_id !== streamId || !read.complete ||
      read.received !== expected.length) throw new Error('history read');
  await renderedHistory(page, streamId, expected);
}

async function sendOnce(page) {
  const pane = await openChat(page, sendStream);
  const message = pane.locator('[data-next-message]');
  await message.focus();
  await page.keyboard.insertText(sendText);
  await pane.locator('[data-next-send]').click();
  await renderedHistory(page, sendStream, sendRows);
}

async function checkDashboard(page) {
  await page.locator('.rail-button[aria-label="Dashboards"]').click();
  await page.locator('.popover:not([hidden]) .dashboard-choice')
    .filter({ hasText: /^Fixture$/ }).click();
  const dashboard = page.locator('.card.hosted-dashboard:not([hidden])');
  await dashboard.locator('[data-rehearsal-board="mounted"]').waitFor({ state: 'visible' });
  await dashboard.getByRole('button', { name: 'Close dashboard', exact: true }).click();
  await dashboard.waitFor({ state: 'hidden' });
}

async function main() {
  const [root, port, candidate] = process.argv.slice(2);
  if (process.argv.length !== 5 || !path.isAbsolute(root) ||
      !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535 ||
      !/^[a-f0-9]{40}$/.test(candidate) || candidate === previousBuild) throw new Error('fixture');
  const origin = new URL('https://127.0.0.1:' + port).origin;
  const cert = new X509Certificate(fs.readFileSync(path.join(root, 'cert')));
  if (!cert.checkIP('127.0.0.1')) throw new Error('certificate');
  const pin = createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  const { chromium } = require('playwright');
  const { headlessChromeArgs, localChromeEnv } = require('../test/e2e/lib/local_chrome.cjs');
  const home = path.join(root, 'home');
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PENTACLE_CHROME || undefined,
    args: headlessChromeArgs(['--no-proxy-server', '--ignore-certificate-errors-spki-list=' + pin], { playwright: true }),
    env: localChromeEnv(root, { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: path.join(root, 'tmp'),
      PATH: process.env.PATH, LANG: 'en_US.UTF-8' }),
  });
  let input;
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      return url.origin === origin && request.method() === 'GET' && url.pathname !== '/login'
        ? route.continue() : route.abort('blockedbyclient');
    });
    await context.addInitScript(installLinkedChatFixture);
    const page = await context.newPage();
    page.setDefaultTimeout(browserWait.timeout);
    let original;
    let index = 0;
    let epoch = 0;
    // Attach the iterator immediately so a checkpoint queued during launch is retained.
    input = readline.createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });
    for await (const checkpoint of input) {
      if (checkpoint !== checkpoints[index]) throw new Error('sequence');
      proofStage = checkpoint + ':connection';
      if (checkpoint === 'initial') {
        const response = await page.goto(origin + '/');
        if (!response?.ok()) throw new Error('open');
        // This handle cannot survive a reload or be used in a different document.
        original = await page.evaluateHandle(() => {
          window.__rehearsalOriginalDocument = true;
          return document;
        });
      }
      const build = checkpoint === 'initial' || checkpoint === 'restored' ? previousBuild : candidate;
      epoch = await freshConnection(page, original, origin, epoch, build);
      proofStage = checkpoint + ':retained-history';
      await readHistory(page, retainedStream, retainedRows);
      proofStage = checkpoint + ':send';
      if (checkpoint === 'switched') await sendOnce(page);
      proofStage = checkpoint + ':send-history';
      await readHistory(page, sendStream, checkpoint === 'initial' ? [] : sendRows);
      proofStage = checkpoint + ':dashboard';
      if (checkpoint === 'switched') await checkDashboard(page);
      proofStage = checkpoint + ':document';
      if (!await page.evaluate(handle => document === handle, original)) throw new Error('document changed');
      if (checkpoint === 'restored') {
        // First prove rollback in the original document, then make an explicit
        // reload of the same tab and verify the restored build and both chats.
        proofStage = 'reload:connection';
        await original.dispose();
        const response = await page.reload({ waitUntil: 'domcontentloaded' });
        if (!response?.ok() || await page.evaluate(() => window.__rehearsalOriginalDocument)) {
          throw new Error('reload');
        }
        const reloaded = await page.evaluateHandle(() => document);
        await freshConnection(page, reloaded, origin, 0, previousBuild);
        proofStage = 'reload:retained-history';
        await readHistory(page, retainedStream, retainedRows);
        proofStage = 'reload:send-history';
        await readHistory(page, sendStream, sendRows);
        proofStage = 'reload:dashboard';
        await checkDashboard(page);
        await reloaded.dispose();
      }
      proofStage = checkpoint + ':send-count';
      const attempts = fs.readFileSync(path.join(root, 'send-attempts'), 'utf8').trim();
      if (attempts !== (checkpoint === 'initial' ? '0' : '1')) throw new Error('send count');
      index++;
      process.stdout.write('ok\n');
    }
    if (index !== checkpoints.length) throw new Error('incomplete checkpoints');
  } finally {
    input?.close();
    await browser.close();
  }
}

main().catch(() => {
  process.stderr.write('reconnect-failed ' + proofStage + '\n');
  process.exitCode = 1;
});
