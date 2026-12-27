'use strict';
const H = require('./next_lanes_harness');
const { fixtureRequest } = require('./closed_chat_scenario');
const { pin } = require('./daemon_checkout');
const pane = '[data-pane=chat]';
const field = pane + ' [data-next-message]';
const survivor = 'local:web-gate-survivor';

const { visit, openChat, closeChat } = require('./real_page');
const { command } = require('./next_chat_tools_scenarios');

async function history(ctx) {
  const { session, report, timeoutMs, fixture } = ctx;
  await session.waitFor("document.querySelector('.pane .thread-inner')?.dataset.streamId === 'local:web-gate-assistant'", { timeoutMs });
  report.ok('first visit selects Assistant and shows its composer', await session.eval(
    "!!document.querySelector('.pane:not([hidden]) [data-next-message]') && !document.querySelector('.chat-card:not([hidden])')"));
  const info = await session.eval(`(async () => {
    const state = await window.cc.getChatStreamState();
    const build = await window.cc.getBuild();
    const config = await window.cc.getConfig();
    return { daemon: state.runtime_sha, build: build.buildId, injected: window.__PENTACLE_CONFIG__.buildId,
      hosts: config.hostIds, local: config.chatStream.localHost, name: !!window.HOST.hostname };
  })()`);
  report.ok('the displayed app uses the active build and configured hosts', info.daemon === pin.commit
    && info.build && info.build === info.injected && info.local === 'local' && info.hosts.includes('local2') && info.name, info);
  await openChat(ctx, fixture.streamId);
  const thread = pane + ' .thread';
  for (const {kind, text} of fixture.transcript) {
    await session.waitFor(`document.querySelector('${thread}')?.textContent.includes(${JSON.stringify(text)})`, { timeoutMs });
    report.ok(kind + ' is painted once in its own stream', await session.eval(`
      [...document.querySelectorAll('${thread} article.slot-chat-row')].filter(row => row.textContent.includes(${JSON.stringify(text)})).length === 1`));
  }
  await session.click(pane + ' [aria-label="Close"]');
  await openChat(ctx, 'local2:web-gate-second-host');
  await session.waitFor(`!!document.querySelector('${thread} .slot-chat-md-heading')`, { timeoutMs });
  report.ok('the second host keeps genuine Markdown and a safe external link in history', await session.eval(`
    document.querySelector('${thread} .slot-chat-md-heading').textContent === 'Result' &&
    !!document.querySelector('${thread} a[href="https://example.com/docs"]') &&
    !!document.querySelector('${thread} .slot-chat-md-icode')`));
}

async function drafts(ctx) {
  const { session, report, fixture, timeoutMs } = ctx;
  const value = () => session.eval(`document.querySelector('${field}').value`);
  const first = 'unsent first\nsecond line';
  const frames = [];
  const onFrame = raw => {
    const message = JSON.parse(String(raw));
    if (message.method === 'Network.webSocketFrameSent') frames.push(message.params.response.payloadData || '');
  };
  session.ws.on('message', onFrame);
  try {
    await session.send('Network.enable');
    await visit(ctx);
    await openChat(ctx, fixture.streamId);
    await session.type(field, first);
    await closeChat(ctx);
    await openChat(ctx, survivor);
    report.ok('the second chat does not inherit the first draft', await value() === '');
    await session.type(field, 'unsent second');
    await closeChat(ctx);
    await openChat(ctx, fixture.streamId);
    report.ok('the first multiline draft stays with its stream', await value() === first);
    await session.eval(`window.__sends = []; window.PentacleChatStore.setSendBridge(async args => {
      window.__sends.push(args); await new Promise(resolve => window.__release = resolve); return {ok:true};
    }); true`);
    await session.click(pane + ' [data-next-send]');
    await session.waitFor('window.__sends.length === 1', { timeoutMs });
    report.ok('only the submitted draft retires while its receipt is pending', await value() === ''
      && await session.eval(`window.__sends[0].text === ${JSON.stringify(first)}`));
    await session.type(field, 'next draft');
    await closeChat(ctx);
    await openChat(ctx, survivor);
    await session.eval('window.__release(); true');
    report.ok('late completion leaves the other draft alone', await value() === 'unsent second');
    await closeChat(ctx);
    await openChat(ctx, fixture.streamId);
    report.ok('the replacement draft survives without a second submission',
      await value() === 'next draft' && await session.eval('window.__sends.length === 1'));
    await session.type(field, '');
    await closeChat(ctx);
    await openChat(ctx, survivor);
    await closeChat(ctx);
    await openChat(ctx, fixture.streamId);
    report.ok('an emptied draft stays empty', await value() === '');
    const stored = await session.eval('JSON.stringify([{ ...localStorage }, { ...sessionStorage }])');
    const unsent = ['unsent second', 'next draft'];
    report.ok('unsent draft text is neither transmitted nor stored', frames.length > 0
      && unsent.every(text => !stored.includes(text) && !frames.some(frame => frame.includes(text))),
    { frames: frames.length });
  } finally { session.ws.off('message', onFrame); }
}

async function schedule({ session, report }) {
  const id = '5ced0000-0000-4000-8000-000000000001';
  const get = () => session.eval(`window.cc.recurringGet('${id}').then(r => r.recurring)`);
  const before = await get();
  const shot = await session.eval("window.cc.scheduleGet('sched-web-gate-oneshot').then(r => r.schedule)");
  report.ok('weekly Chicago rule and pending one-shot are readable over the production bridge',
    before.state === 'active' && before.recurrence.every === 'weekly' && before.recurrence.at_time === '02:00'
    && before.recurrence.tz === 'America/Chicago' && shot.schedule_id === 'sched-web-gate-oneshot'
    && JSON.stringify(shot).includes('web gate one-shot reminder'), { before, shot });
  for (const [action, expected] of [['Pause', 'paused'], ['Resume', 'active']]) {
    const result = await session.eval(`window.cc.recurring${action}('${id}')`);
    report.ok(action + ' changes the daemon row', result.ok && (await get()).state === expected, result);
  }
  const update = await session.eval(`window.cc.recurringUpdate('${id}', {at_time:'03:30'})`);
  const after = await get();
  report.ok('editing the rule re-arms the next fire in its time zone', update.ok && after.recurrence.at_time === '03:30'
    && after.next_fire_at_utc !== before.next_fire_at_utc && /T0[89]:30:00/.test(after.next_fire_at_utc), after);
}

async function questions(ctx) {
  const { session, runtime, report, timeoutMs } = ctx;
  const owned = [];
  const status = q => fixtureRequest(runtime, H.PRODUCER, { type: 'prompt.status', question_id: q.question_id });
  await visit(ctx);
  try {
    const free = await H.seedQuestion(ctx, owned, { key: 'free-root', title: 'Synthetic free answer', responseMode: 'free_text' });
    const pending = await H.seedQuestion(ctx, owned, { key: 'pending-root', title: 'Leave me open' });
    await H.openQuestion(ctx, free.question_id);
    const page = `.questions-face .nq-page[data-question-id="${free.question_id}"]`;
    const send = page + ' .next-question-send';
    const input = page + ' .next-question-own';
    await session.type(input, '   ');
    report.ok('the answer field is named and cannot submit whitespace', await session.eval(`
      !!document.querySelector('${input}').getAttribute('aria-label') && document.querySelector('${send}').disabled`));
    const text = 'first response\nsecond line';
    await session.type(input, text);
    await session.eval(`(() => {
      const resolve = window.cc.notificationResolve;
      window.__answers = [];
      window.cc.notificationResolve = (...args) => { window.__answers.push(args[0]); return resolve(...args); };
      const button = document.querySelector('${send}'); button.click(); button.click();
    })()`);
    await session.waitFor(`!!document.querySelector('${page} .next-question-sent-answer')`, { timeoutMs });
    const answered = (await status(free)).question;
    const ids = await session.eval('window.__answers');
    report.ok('one complete multiline response reaches only the selected question and its producer',
      answered.producer_stream_id === H.PRODUCER && answered.state === 'answered' && answered.answer.text === text
      && ids.length === 1 && ids[0] === free.notification_id && (await status(pending)).question.state === 'open', { ids, answered });
    await visit(ctx);
    await H.openQuestionList(ctx);
    const listed = id => `.questions-face [data-question-id="${id}"]`;
    await session.waitFor(`!!document.querySelector(${JSON.stringify(listed(pending.question_id))})`, { timeoutMs });
    report.ok('a reload keeps the waiting question and does not offer the answered one again',
      await session.eval(`!document.querySelector(${JSON.stringify(listed(free.question_id))})`));
  } finally { await H.cleanupQuestions(ctx, owned, report); }
}

module.exports = { openChat, history, drafts, questions, schedule };

module.exports.closedChat = async ctx => {
  const { session, fixture, runtime, report, timeoutMs } = ctx;
  const owned = [];
  try {
    const pending = await H.seedQuestion(ctx, owned, { key: 'surviving', title: 'Second chat question', producerStreamId: survivor });
    // Get a distinct inventory into the host cache before this document goes away.
    // The daemon deduplicates unchanged inventories, so the next page can see
    // the removal as its very first inventory push.
    await command(ctx, { reset: true,
      settings: { rows: { [fixture.sessionName]: { display_name: 'Closing after reload' } } } });
    await session.waitFor(`window.PentacleChatStore.getState().sessions.some(s =>
      s.stream_id === '${fixture.streamId}' && s.display_name === 'Closing after reload')`,
      { timeoutMs, label: 'host inventory before reload' });
    await session.eval('window.__beforeCloseReload = true');
    await session.send('Page.reload');
    await session.waitFor('!window.__beforeCloseReload && !!window.PentacleChatStore', { timeoutMs });
    await openChat(ctx, fixture.streamId);
    await openChat(ctx, survivor, 'chat2');
    const other = '[data-pane=chat2] [data-next-message]';
    await session.type(other, 'surviving draft');
    const closed = await fixtureRequest(runtime, fixture.streamId, {
      type: 'close', host: fixture.host, session_name: fixture.sessionName,
    });
    report.ok('the target fixture retires itself', closed.type === 'close.ok' && closed.ok);
    await session.waitFor(`document.querySelector('${pane}').hidden &&
      !window.PentacleChatStore.getState().sessions.some(s => s.stream_id === '${fixture.streamId}')`,
      { timeoutMs, label: 'closed card and inventory retire' });
    const stored = await fixtureRequest(runtime, survivor, { type: 'prompt.status', question_id: pending.question_id });
    report.ok('the second card, its draft and pending question survive closure', stored.question?.state === 'open'
      && await session.eval(`!!document.querySelector('${other}').getClientRects().length &&
        document.querySelector('${other}').value === 'surviving draft'`));
  } finally {
    try { await command(ctx, { reset: true }); }
    finally { await H.cleanupQuestions(ctx, owned, report); }
  }
};

module.exports.hostRecovery = async ctx => {
  const { session, report, timeoutMs } = ctx;
  await openChat(ctx, survivor);
  await session.type(field, 'draft before restart');
  await session.eval('window.__restartDocument = true');
  await ctx.killDaemon();
  await session.waitFor('window.cc.getChatStreamState().then(s => !s.connected)', { timeoutMs });
  report.ok('the running browser observes the daemon disconnect', true);
  await ctx.stopHost();
  await session.waitFor('!window.cc.webConnectionState().open', { timeoutMs });
  await ctx.cdp.sleep(8000);
  await ctx.startDaemonSamePort();
  await ctx.startHostSamePort();
  await session.waitFor(`window.cc.webConnectionState().open && window.PentacleChatStore.getState().connected && window.cc.getChatStreamState().then(s =>
    s.connected && s.runtime_sha === '${pin.commit}' && s.sessions.some(row => row.stream_id === '${survivor}'))`,
    { timeoutMs, label: 'daemon first, fresh host, same socket address' });
  await session.eval(`document.querySelector('${field}').focus()`);
  await session.send('Input.insertText', { text: ' recovered' });
  report.ok('the original document regains input on the same chat with its existing draft and transcript',
    await session.eval(`window.__restartDocument && document.querySelector('${field}').value === 'draft before restart recovered'
      && document.querySelector('${pane} .thread').textContent.includes('fixture assistant reply for the web gate')`));
};
