'use strict';

// Fresh renderer frames through the production transcript renderer.
// These checks make no provider, transport or steering-ledger delivery claim.
async function publicChatRendererContracts(ctx) {
  const { session, report, cdp, timeoutMs, fixture } = ctx;
  if (!fixture) throw new Error('public renderer contract requires the owned seeded fixture');
  const { waitForValue } = require('./web_scenarios');
  const stream = JSON.stringify(fixture.streamId);
  await waitForValue(session, cdp, `window.PentacleChatStore.getState().sessions.some(row => row.stream_id === ${stream})`, Boolean,
    { timeoutMs, label: 'owned fixture inventory ready' });
  const ordering = await session.eval(`(() => {
    const store = window.PentacleChatStore;
    const row = store.getState().sessions.find(row => row.stream_id === ${stream});
    store.applyFrame({ type: 'snapshot', sessions: [row], events: [], drafts: {} });
    const event = (daemon_seq, kind, text) => ({ daemon_seq, kind, text,
      stream_id: ${stream}, host: row.host, provider: row.provider, session_name: row.session_name,
      session_id: 'synthetic-renderer-session', timestamp: new Date(1700000000000 + daemon_seq * 1000).toISOString() });
    const frames = [event(1, 'USER', 'Synthetic first request'),
      event(2, 'ASSIST', 'Synthetic first reply'), event(3, 'USER', 'Synthetic steering request')];
    for (const event of frames) store.applyFrame({ type: 'chat.event', event });
    store.applyFrame({ type: 'chat.event', event: frames[1] });
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      window.PentacleChatView.renderStreamTranscript(${stream}, container);
      return { text: container.textContent,
        sequences: store.getState().events.filter(event => event.stream_id === ${stream}).map(event => event.daemon_seq) };
    } finally { container.remove(); }
  })()`);
  const order = ['Synthetic first request','Synthetic first reply','Synthetic steering request'].map(text => ordering.text.indexOf(text));
  report.ok('renderer fresh seq1/2/3 remain ordered and duplicate raw frame renders once',
    JSON.stringify(ordering.sequences) === '[1,2,3]' && order.every(index => index >= 0)
      && order[0] < order[1] && order[1] < order[2]
      && ordering.text.split('Synthetic first reply').length === 2, ordering);
  report.note('steering assertion is merged renderer order only; no steering-ledger or provider-delivery proof');

  const lateAnswer = await session.eval(`(() => {
    const store = window.PentacleChatStore;
    const saved = store.getState();
    const row = saved.sessions.find(row => row.stream_id === ${stream});
    const event = { daemon_seq: 4, stream_id: ${stream}, host: row.host, provider: row.provider,
      session_name: row.session_name, session_id: 'synthetic-renderer-session',
      timestamp: new Date(1700000000500).toISOString(), kind: 'USER',
      text: JSON.stringify({ type: 'notification.answer', answer: {
        notification_id: 'timestamp-answer', text: 'Synthetic earlier answer' } }) };
    store.applyFrame({ type: 'chat.event', event });
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      container.innerHTML = window.PentacleChatView.renderTranscriptTimelineHtml(store.selectSessionDetail(${stream}), undefined, {
        resolvedQuestions: [{ notification_id: 'timestamp-restored', state: 'answered',
          resolved_at: new Date(1700000000750).toISOString(),
          question: { state: 'answered', answer: { text: 'Synthetic restored answer' } } }],
      });
      return { text: container.textContent,
        times: store.selectSessionDetail(${stream}).transcriptItems.map(item => item.timestamp) };
    } finally {
      container.remove();
      store.applyFrame({ type: 'snapshot', sessions: saved.sessions, events: saved.events, drafts: {} });
    }
  })()`);
  const latePositions = ['Synthetic earlier answer', 'Synthetic restored answer', 'Synthetic first request',
    'Synthetic first reply', 'Synthetic steering request'].map(text => lateAnswer.text.indexOf(text));
  report.ok('late and restored question answers render in timestamp order before newer chat',
    latePositions.every((position, index) => position >= 0 && (!index || position > latePositions[index - 1])), lateAnswer);
}
module.exports = { publicChatRendererContracts };
