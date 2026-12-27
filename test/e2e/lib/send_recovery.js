'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { daemonPath, pin } = require('./daemon_checkout');

const name = 'send-refusal-fixture';
const stream = 'local:' + name;
const card = '[data-pane=chat]';
const input = card + ' [data-next-message]';

// Only the terminal counterpart is synthetic. Its native-format transcript
// goes through the daemon's normal ingest, send receipt and history paths.
async function seed(python, scratch) {
  const own = process.env.TMUX_TMPDIR;
  if (!own || own !== process.env.PENTACLE_RUNTIME_DIR || process.env.TMUX) throw new Error('send recovery needs a private tmux server');
  const fixture = daemonPath('test/e2e/lib/web_host_recovery_fixture.py');
  const tmux = path.join(scratch, 'tmux');
  fs.symlinkSync(execFileSync('which', ['tmux'], { encoding: 'utf8' }).trim(), tmux);
  fs.writeFileSync(path.join(scratch, 'native.jsonl'), '');
  execFileSync(tmux, ['new-session', '-d', '-s', name, '-x', '180', '-y', '50', python, fixture, 'provider', scratch]);
  const { pollUntil } = require('./web_scenarios');
  await pollUntil(() => execFileSync(tmux, ['capture-pane', '-p', '-t', '=' + name + ':'], { encoding: 'utf8' }),
    value => value.includes('READY'), 10000, 'synthetic counterpart');
  execFileSync(python, [fixture, 'seed', scratch], { cwd: daemonPath() });
}

async function browserSendRecovery(ctx) {
  try {
    await ctx.configureModeler(true);
    await ctx.session.waitFor("location.protocol === 'https:' && !!document.querySelector('.next-app') && !!window.cc && window.cc.getChatStreamState().then(s => s.connected)", {timeoutMs: ctx.timeoutMs});
    await sendTurn(ctx);
    await assistantEntry(ctx);
    // configureModeler runs the real Web server with the scratch identity.
    await require('./web_scenarios').rootStatus(ctx.session, ctx.report, 'authenticated');
  } finally {
    await ctx.configureModeler(null);
  }
}

async function sendTurn(ctx) {
  const { session, report, runtime, timeoutMs } = ctx;
  const text = 'Browser turn ' + randomUUID();
  const reply = 'Synthetic reply: ' + text;
  const submissions = path.join(runtime.fixtureScratch, 'submissions.jsonl');
  const read = () => fs.existsSync(submissions)
    ? fs.readFileSync(submissions, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  const { pollUntil } = require('./web_scenarios');
  const wait = (expression, label) => session.waitFor(expression, { timeoutMs, label });
  const events = `window.PentacleChatStore.getState().events.filter(e => e.stream_id === '${stream}' && ['USER','ASSIST_TEXT'].includes(e.kind))`;
  const transcript = `[...document.querySelectorAll('${card} article.slot-chat-row')].map(row => row.textContent)`;
  const ready = `window.cc.getChatStreamState().then(s => s.connected && s.runtime_sha === '${pin.commit}' && s.sessions.some(row => row.stream_id === '${stream}'))`;
  await wait(ready, 'controlled stream on the authenticated daemon');
  const open = async () => {
    const selected = `document.querySelector('${card} .thread-inner')?.dataset.streamId === '${stream}'`;
    if (!await session.eval(selected)) {
      await require('./real_page').openChat(ctx, stream);
    }
  };
  await open();
  await session.eval(`document.querySelector('${input}').focus()`);
  await session.send('Input.insertText', { text });
  await wait(`document.querySelector('${card} [data-next-send]')?.disabled === false`, 'send enabled');
  await session.click(card + ' [data-next-send]');
  await pollUntil(read, rows => rows.length > 0, timeoutMs, 'browser send reaches the counterpart');
  report.ok('one browser turn crosses the native input boundary', read().length === 1 && read()[0].text === text);
  await wait(`${events}.some(e => e.kind === 'USER' && e.text === '${text}' && (e.correlatedDaemonSeq ?? e.daemon_seq) && e.optimistic_id && e.request_id && e.receipt_id)`, 'committed USER with optimistic identity');
  report.ok('no response appears before the counterpart releases it', await session.eval(`${events}.length === 1 && !${transcript}.some(row => row.includes('${reply}'))`));
  fs.writeFileSync(path.join(runtime.fixtureScratch, 'release-1'), '');
  const verify = async phase => {
    // A fresh document paints the last-message preview before the history arrives.
    await wait(`${transcript}.some(row => row.includes('${reply}')) &&
      ${transcript}.some(row => row.includes('${text}') && !row.includes('${reply}'))`, phase + ' history visible');
    const rows = await session.eval(transcript);
    const stored = await session.eval(`${events}.map(e => ({kind:e.kind, text:e.text, daemon_seq:e.correlatedDaemonSeq ?? e.daemon_seq}))`);
    report.ok(phase + ' has one matching USER and one later assistant reply on the same stream',
      stored.length === 2 && stored[0].kind === 'USER' && stored[0].text === text && stored[1].kind === 'ASSIST_TEXT'
      && stored[1].text === reply && stored[1].daemon_seq > stored[0].daemon_seq
      && rows.filter(row => row.includes(text)).length === 2 && rows.filter(row => row.includes(reply)).length === 1, { stored, rows });
    return stored;
  };
  const before = await verify('live transcript');
  await session.type(input, 'continue after reconnect');
  await session.eval('window.__recoveryDocument = true');
  await ctx.stopHost();
  await wait('window.cc.webConnectionState().open === false', 'browser notices host disconnect');
  await ctx.startHostSamePort();
  await wait('window.cc.webConnectionState().open === true && ' + ready, 'fresh authenticated host connection');
  await session.eval(`window.cc.requestStreamEvents({streamId:'${stream}', limit:20})`);
  const after = await verify('replayed history');
  report.ok('reconnect retains the document, draft and exact committed identities without resending',
    JSON.stringify(before) === JSON.stringify(after) && read().length === 1
    && await session.eval(`window.__recoveryDocument && document.querySelector('${input}').value === 'continue after reconnect'`));
  await session.send('Page.reload');
  await wait('!window.__recoveryDocument && !!window.cc && ' + ready, 'new authenticated document');
  await open();
  const reloaded = await verify('after reload');
  report.ok('reload retains committed identities and does not repeat the send',
    JSON.stringify(before) === JSON.stringify(reloaded) && read().length === 1);
}
// The current Assistant entry targets a unique composite directly. The pinned
// daemon stores its USER and deliberately leaves the routing worker inert.
async function assistantEntry({ session, report, timeoutMs }) {
  const id = 'local:web-gate-assistant';
  const text = 'Assistant entry ' + randomUUID();
  const assistant = '[data-pane=assistant]';
  const wait = (expression, label) => session.waitFor(expression, { timeoutMs, label });
  await session.click(card + ' [aria-label="Close"]');
  await wait(`document.querySelector('${assistant} .thread-inner')?.dataset.streamId === '${id}'`, 'Assistant composite');
  await session.eval(`document.querySelector('${assistant} [data-next-message]').focus()`);
  await session.send('Input.insertText', { text });
  await wait(`document.querySelector('${assistant} [data-next-send]')?.disabled === false`, 'Assistant send enabled');
  await session.click(assistant + ' [data-next-send]');
  const matches = `window.PentacleChatStore.getState().events.filter(e => e.kind === 'USER' && e.text === '${text}')`;
  await wait(`${matches}.some(e => e.correlatedDaemonSeq || e.daemon_seq)`, 'Assistant USER committed');
  await session.eval('window.__assistantDocument = true');
  await session.send('Page.reload');
  await wait(`!window.__assistantDocument && document.querySelector('${assistant} .thread-inner')?.dataset.streamId === '${id}'`, 'Assistant restored');
  await session.eval(`window.cc.requestStreamEvents({streamId:'${id}', limit:20})`);
  await wait(`${matches}.length > 0`, 'Assistant message restored from history');
  const targets = await session.eval(`${matches}.map(e => e.stream_id)`);
  report.ok('Assistant sends once to its composite without also sending to the backing chat',
    targets.length === 1 && targets[0] === id, targets);
}

module.exports = { seed, browserSendRecovery };
