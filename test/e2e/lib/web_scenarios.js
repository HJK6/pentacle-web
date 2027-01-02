'use strict';
const { crossOriginBoundary } = require('./cross_origin_scenario');

async function waitForValue(session, cdp, expression, predicate,
  { timeoutMs = 30000, intervalMs = 300, label = expression } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try { last = await session.eval(`(async () => (${expression}))()`); } catch { last = undefined; }
    if (predicate(last)) return last;
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${label} (last: ${JSON.stringify(last)?.slice(0, 300)})`);
    }
    await cdp.sleep(intervalMs);
  }
}

async function pollUntil(read, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    last = read();
    if (predicate(last)) return last;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

// ── the scenarios ───────────────────────────────────────────────────────────

async function webDefaultRoutes({ session, report, url }) {
  const query = '?view=chat&stream=local%3Aweb-gate-1';
  for (const route of ['/next', '/next/']) {
    const res = await fetch(new URL(route + query, url), { redirect: 'manual' });
    report.ok(route + ' preserves search on redirect to root', [301,302,307,308].includes(res.status)
      && new URL(res.headers.get('location'), url).href === url + query);
  }
  await rootStatus(session, report, 'loopback');
}

async function rootStatus(session, report, identity) {
  const statuses = await session.eval(`Promise.all(
    ['/', '/next/report.css', '/legacy', '/legacy/', '/web.html', '/fixture.html', '/bundle.js', '/asset-popout.html']
      .map(async route => [route, (await fetch(route, { redirect: 'manual' })).status])
  )`);
  report.ok(identity + ' production root and report CSS load, retired routes return 404',
    statuses.every(([, status], index) => status === (index < 2 ? 200 : 404)), statuses);
  report.ok('root loads the production bundle and styles', await session.eval(`
    location.pathname === '/' && !!document.querySelector('.next-app') &&
    ['bundle.js','style.css','report.css'].every(file => performance.getEntriesByName(location.origin + '/next/' + file).length > 0)`));
}

// The page installs the bridge and the host-injected config matches HTTP.
async function transportAndConfig(ctx) {
  const { session, report, cdp, url, timeoutMs } = ctx;
  await waitForValue(session, cdp, '!!(window.cc && window.HOST)', (v) => v === true,
    { timeoutMs, label: 'window.cc installed' });
  report.ok('window.cc and window.HOST install before the renderer runs', true);

  const injected = await session.eval('({ hostname: window.HOST.hostname, platform: window.HOST.platform, hasConfig: !!window.__PENTACLE_CONFIG__ })');
  report.ok('the host injected the computed config', injected.hasConfig && !!injected.hostname, injected);

  const viaCc = await session.eval('window.cc.getConfig().then(c => ({ appName: c.appName, hostIds: c.hostIds, localHostId: c.localHostId }))', { awaitPromise: true });
  const viaHttp = await fetch(new URL('/api/config', url)).then((r) => r.json());
  report.ok('getConfig() over the websocket matches GET /api/config',
    viaCc.appName === viaHttp.appName && JSON.stringify(viaCc.hostIds) === JSON.stringify(viaHttp.hostIds),
    { viaCc, viaHttp: { appName: viaHttp.appName, hostIds: viaHttp.hostIds } });
}

async function slotAttachTypeResizeKill(ctx) {
  const { session, report, cdp, timeoutMs, tmux, url } = ctx;
  const { origin, pathname } = new URL(url);
  await session.waitFor(
    `location.origin === ${JSON.stringify(origin)} && location.pathname === ${JSON.stringify(pathname)} && typeof window.cc?.checkSession === "function"`,
    { timeoutMs, label: 'PTY bridge on the expected page' });
  const sessionName = `ptest-web-${process.pid}-${Date.now().toString(36)}`;
  tmux(['new-session', '-d', '-s', sessionName, 'sh', '-c', 'stty raw -echo; exec cat']);
  report.ok('local ptest tmux session created', tmux(['has-session', '-t', `=${sessionName}`]) === '');

  const known = await session.eval(`window.cc.checkSession(${JSON.stringify(sessionName)}, 'local')`, { awaitPromise: true });
  report.ok('checkSession sees the local session over the websocket', known === true, { known });

  await session.eval(`(() => {
    window.__gate = { data: '', exits: [] };
    window.cc.onPtyData((slot, data) => { if (slot === 0) window.__gate.data += data; });
    window.cc.onPtyExit((slot, code) => window.__gate.exits.push([slot, code]));
    return true;
  })()`);
  const paneId = await session.eval(`window.cc.createPty(0, ${JSON.stringify(sessionName)}, 'local', 80, 24)`, { awaitPromise: true });
  report.ok('createPty attaches the slot and returns a pane id', /^%\d+$/.test(String(paneId)), { paneId });

  await session.eval("window.cc.writePty(0, 'echo WEBOK\\r'), true");
  const buffer = await waitForValue(session, cdp, 'window.__gate.data', (d) => String(d).includes('WEBOK'),
    { timeoutMs, label: 'WEBOK echoed back to the browser' });
  report.ok('typing round-trips browser -> host -> tmux -> browser', String(buffer).includes('WEBOK'));

  const widthBefore = Number(tmux(['display', '-p', '-t', String(paneId), '#{pane_width}']));
  await session.eval('window.cc.resizePty(0, 120, 40), true');
  const widthAfter = await pollUntil(
    () => Number(tmux(['display', '-p', '-t', String(paneId), '#{pane_width}'])),
    (w) => w === 120, timeoutMs, 'tmux pane resized');
  report.ok('resizePty resizes the real tmux pane', widthAfter === 120 && widthBefore !== widthAfter, { widthBefore, widthAfter });

  const clientsBefore = tmux(['list-clients', '-t', `=${sessionName}`, '-F', 'x']).split('\n').filter(Boolean).length;
  await session.eval('window.cc.killPty(0)', { awaitPromise: true });
  const clientsAfter = await pollUntil(
    () => tmux(['list-clients', '-t', `=${sessionName}`, '-F', 'x']).split('\n').filter(Boolean).length,
    (n) => n === 0, timeoutMs, 'the tmux client to detach');
  const sessionAlive = (() => { try { tmux(['has-session', '-t', `=${sessionName}`]); return true; } catch { return false; } })();
  report.ok('killPty releases the attach without killing the tmux session',
    clientsBefore > 0 && clientsAfter === 0 && sessionAlive, { clientsBefore, clientsAfter, sessionAlive });
}

async function multilineNotificationAnswer(ctx) {
  const { session, report, fixture } = ctx;
  if (!fixture) return;
  await session.eval(`window.cc.requestStreamEvents({ streamId: ${JSON.stringify(fixture.streamId)}, limit: 30 })`);
  const painted = await session.eval(`(() => {
    const container = document.createElement('div');
    container.className = 'cosmic';
    document.body.appendChild(container);
    const detail = window.PentacleChatView.renderStreamTranscript(${JSON.stringify(fixture.streamId)}, container);
    const item = detail.transcriptItems.find(item => item.notificationId === 'notification-multiline-web-fixture');
    const row = container.querySelector('.slot-chat-v3-answers');
    if (row) row.open = true;
    const answer = row?.querySelector('.slot-chat-v3-answer-text');
    const node = answer?.firstChild;
    const lineTop = (start, end) => {
      if (!node) return null;
      const range = document.createRange();
      range.setStart(node, start); range.setEnd(node, end);
      return range.getBoundingClientRect().top;
    };
    const result = { text: item?.text, eventCase: item?.eventCase,
      answerText: answer?.textContent, whiteSpace: answer && getComputedStyle(answer).whiteSpace,
      firstLineTop: lineTop(0, 8), secondLineTop: lineTop(9, 17),
      rowText: row?.innerText, rawVisible: container.innerText.includes('[notification.answer]') };
    container.remove();
    return result;
  })()`);
  report.ok('multiline notification answer keeps original LF in a compact history row',
    painted.text === 'Operator answered: line one\nline two' &&
    painted.eventCase === 'agent-question-answer' &&
    painted.answerText === 'line one\nline two' && painted.whiteSpace === 'pre-wrap' &&
    painted.secondLineTop > painted.firstLineTop && !painted.rawVisible,
    painted);
}

const SCENARIOS = [
  ['root-chat-history', require('./root_journeys').history],
  ['real-page-live-append', require('./real_page_history').liveAppendBudget],
  ['real-page-host-glyphs', require('./real_page_host_glyphs').hostGlyphs],
  ['real-page-report-selection', require('./real_page_report_selection').realPageReportSelection],
  ['real-page-dashboard-catalog', require('./real_page_dashboards').realPageDashboardCatalog],
  ['real-page-hosted-viewer', require('./real_page_dashboards').realPageHostedViewerCredentials],
  ['multiline-notification-answer', multilineNotificationAnswer],
  ['chat-file-delivery', require('./chat_file_delivery_scenario').chatFileDelivery],
  ['web-wrap-paste', require('./wrap_paste_scenario').wrapPasteProof],
  ['public-chat-renderer-contracts', require('./public_chat_renderer_contracts').publicChatRendererContracts],
  ['scheduled-section', require('./root_journeys').schedule],
  ['question-free-text', require('./root_journeys').questions],
  ['composer-draft-per-chat', require('./root_journeys').drafts],
  ['web-voice-reload-after-commit', require('./web_voice_reload_scenario').webVoiceReloadAfterCommit],
  ['transport-and-config', transportAndConfig],
  ['web-default-routes', webDefaultRoutes],
  ['branding', require('./branding_scenario').branding],
  ['cross-origin-boundary', crossOriginBoundary],
  ['slot-attach-type-resize-kill', slotAttachTypeResizeKill],
  ['installed-client-seam', require('./installed_client_seam_scenario').installedClientSeam],
  ...require('./next_design_scenarios.cjs'),
  ...require('./next_design_comments_scenario.cjs'),
  ...require('./next_picture_scenarios.cjs'),
  ['next-hosted-dashboards', require('./next_hosted_dashboards_scenario.cjs').nextHostedDashboards],
  ['next-dashboards-design-only', require('./next_dashboards_design_only_scenario.cjs').nextDashboardsDesignOnly],
  ['next-atrium', require('./next_atrium_scenario.cjs').nextAtrium],
  ['next-dashboard-links', require('./next_dashboard_links_scenario.cjs').nextDashboardLinks],
  ['next-settings-width', require('./next_settings_scenarios').width],
  ['next-settings-mic', require('./next_settings_scenarios').mic],
  ['next-settings-scrollbars', require('./next_settings_scenarios').scrollbars],
  ['next-settings-phone', require('./next_settings_scenarios').phone],
  ['next-chats-switch', require('./next_chat_tools_scenarios').switching],
  ['next-chats-head', require('./next_chat_tools_scenarios').head],
  ['next-chats-rename', require('./next_chat_tools_scenarios').renaming],
  ['next-chats-delete', require('./next_chat_tools_scenarios').deleting],
  ['next-chat-header-tools', require('./next_chat_tools_scenarios').headerTools],
  ['next-chat-header-cover', require('./next_chat_tools_scenarios').headerCover],
  ['next-chat-header-snapshot', require('./next_chat_tools_scenarios').headerSnapshot],
  ['next-chat-header-bare-snapshot', require('./next_chat_tools_scenarios').headerBareSnapshot],
  ['next-chats-unread', require('./next_chat_tools_scenarios').unread],
  ['next-chats-working', require('./next_chat_tools_scenarios').work],
  ['next-chats-send', require('./next_chat_tools_scenarios').sendStatus],
  ['next-send-delivery', require('./next_chat_tools_scenarios').sendDelivery],
  ['next-chats-phone', require('./next_chat_tools_scenarios').phone],
  ['next-fluid-rail', require('./next_scenarios').fluidRail],
  ['next-fluid-assistant-switch', require('./next_scenarios').fluidBartSwitch],
  ['next-head-copy-machine', require('./next_scenarios').headCopyMachine],
  ['next-assistant-full', require('./next_scenarios').assistantFull],
  ['next-assistant-carry', require('./next_scenarios').assistantCarry],
  ['next-chat-history-window', require('./next_scenarios').chatHistoryWindow],
  ['next-fluid-two-chats', require('./next_scenarios').fluidTwoChats],
  ['next-fluid-move', require('./next_scenarios').fluidMove],
  ['next-fluid-sides', require('./next_scenarios').fluidSides],
  ['next-fluid-boundaries', require('./next_scenarios').fluidBoundaries],
  ['next-fluid-phone', require('./next_scenarios').fluidPhone],
  ['next-home-rail', require('./next_scenarios').homeRail],
  ['next-shell-bridge', require('./next_shell_bridge_scenario').nextShellBridge],
  ['next-chat-card', require('./next_scenarios').chatCard],
  ['next-attachment-thumbnail', require('./next_scenarios').attachmentThumbnail],
  ['next-lanes-fixed-width', require('./next_scenarios').fixedLanesWidth],
  ['next-composer', require('./next_scenarios').composer],
  // Lands one real document turn at an isolated seat on a private tmux server; restores the normal daemon after.
  ['next-documents', require('./next_scenarios').documents],
  ['next-voice', require('./next_scenarios').voice],
  ['next-terminal-status', require('./next_scenarios').terminalStatus],
  ['next-new-chat', require('./next_scenarios').newChat],
  ['next-limits-settings', require('./next_scenarios').limitsSettings],
  ['next-narrow-phone', require('./next_scenarios').narrowPhone],
  ['next-lanes-questions', require('./next_scenarios').lanesQuestions],
  ['next-typed-questions', require('./next_scenarios').typedQuestions],
  ['next-report-questions', require('./next_scenarios').reportQuestions],
  ['next-report-review', require('./next_scenarios').reportReview],
  ['next-secret-questions', require('./next_scenarios').secretQuestions],
  ['next-typed-questions-daemon', require('./next_lanes_scenarios').nextTypedQuestionsDaemon],
  ['next-plan-questions', require('./next_lanes_scenarios').nextPlanQuestions],
  ['next-plan-questions-daemon', require('./next_lanes_scenarios').nextPlanQuestionsDaemon],
  ['next-lanes-root', require('./next_lanes_scenarios').nextLanesRoot],
  ['next-lanes-projects', require('./next_lanes_scenarios').nextLanesProjects],
  ['next-lanes-slices', require('./next_lanes_scenarios').nextLanesSlices],
  ['next-lanes-side-by-side', require('./next_lanes_scenarios').nextLanesSideBySide],
  ['next-lanes-drill', require('./next_lanes_scenarios').nextLanesDrill],
  ['next-lanes-waiting', require('./next_lanes_scenarios').nextLanesWaiting],
  ['next-lanes-stop-layout', require('./next_lanes_scenarios').nextLanesStopLayout],
  ['next-questions-list', require('./next_lanes_scenarios').nextQuestionsList],
  ['next-question-answer', require('./next_lanes_scenarios').nextQuestionAnswer],
  ['next-question-skip', require('./next_lanes_scenarios').nextQuestionSkip],
  ['next-question-note', require('./next_lanes_scenarios').nextQuestionNote],
  ['next-question-focus', require('./next_lanes_scenarios').nextQuestionFocus],
  ['next-question-uncertain', require('./next_lanes_scenarios').nextQuestionUncertain],
  ['next-lanes-updates', require('./next_lanes_updates_scenario').nextLanesUpdates],
  ['next-lane-links', require('./next_lanes_e6_scenario').nextLaneLinks],
  ['next-lanes-phone', require('./next_lanes_phone_scenario').nextLanesPhone],
  ['next-lane-data-recovery', require('./next_lanes_late_scenarios').nextLaneDataRecovery],
  ['next-lane-data-evidence', require('./next_lanes_late_scenarios').nextLaneDataEvidence],
  ['next-scroll-focus', require('./next_scenarios').scrollAndFocus],
  ['next-new-chat-parity', require('./next_scenarios').newChatParity],
  ['next-restricted-default-account', require('./next_scenarios').restrictedDefaultAccount],
  ['design-retention', require('../design_retention_probe.cjs').scenario],

  // Host-restart walk runs LAST: it tears the host process (and briefly the
  // daemon) down, so it must not disturb the deterministic scenarios above.
  ['reliability-viewport-fixture', require('./reliability_fixtures').viewportReliability],
  ['reliability-capture-fixture', require('./reliability_fixtures').captureReliability],
  ['browser-send-recovery', require('./send_recovery').browserSendRecovery],
  ['closed-chat-slot', require('./root_journeys').closedChat],
  ['next-head-one-machine', require('./next_scenarios').headOneMachine],
  ['host-restart-restores-input', require('./root_journeys').hostRecovery],
];

// The promise fixture changes the daemon's thread writer policy and desk
// binding. A fresh browser tab alone cannot isolate those persistent changes.
function scenarioBatches(requested) {
  const selected = SCENARIOS.map(([name]) => name)
    .filter(name => !requested.length || requested.includes(name));
  const seam = 'installed-client-seam';
  return [selected.filter(name => name !== seam), selected.filter(name => name === seam)]
    .filter(batch => batch.length);
}

module.exports = { waitForValue, pollUntil, rootStatus, SCENARIOS, scenarioBatches };
