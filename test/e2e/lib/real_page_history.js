'use strict';

// Paint time of live rows on the current app while both chat seats hold a long
// history. Only a browser can time layout and report long tasks.
const { visit, openChat, pane } = require('./real_page');

const json = JSON.stringify;
const second = 'local:web-gate-survivor';

async function liveAppendBudget(ctx) {
  const { session, report, fixture, timeoutMs } = ctx;
  if (!fixture) throw new Error('the append budget requires the owned seeded fixture');
  const streams = [fixture.streamId, second];
  await visit(ctx);
  await openChat(ctx, streams[0]);
  await openChat(ctx, streams[1], 'chat2');

  const thread = seat => `document.querySelector('${pane(seat)} .thread-inner')`;
  await session.eval(`(() => {
    const store = window.PentacleChatStore;
    const rows = store.getState().sessions;
    window.__row = (stream, seq, text) => {
      const row = rows.find(item => item.stream_id === stream);
      return { daemon_seq: seq, kind: seq % 2 ? 'USER' : 'ASSIST_TEXT', text, stream_id: stream,
        host: row.host, provider: row.provider, session_name: row.session_name,
        timestamp: new Date(1800000000000 + seq * 1000).toISOString() };
    };
    return true;
  })()`);
  // A history reply still on its way would land in the middle of the injected rows.
  for (const seat of ['chat', 'chat2']) {
    await session.waitFor(`${thread(seat)}.textContent.includes(${json(fixture.transcript[0].text)})`, { timeoutMs, label: seat + ' seeded history' });
  }
  // One call per chat keeps each under the debugger's 30 s reply limit.
  for (const stream of streams) {
    await session.eval(`(() => {
      for (let i = 0; i < 205; i++) window.PentacleChatStore.applyFrame({ type: 'chat.event',
        event: window.__row(${json(stream)}, 9000000 + i, 'History ' + i + ' ' + 'sample text '.repeat(20)) });
      return true;
    })()`);
  }
  for (const seat of ['chat', 'chat2']) {
    await session.waitFor(`${thread(seat)}.textContent.includes('History 204 ')`, { timeoutMs, label: seat + ' long history' });
  }

  const result = await session.eval(`(async () => {
    const store = window.PentacleChatStore, inner = ${thread('chat')}, scroller = inner.closest('.thread');
    scroller.scrollTop = scroller.scrollHeight;
    const longTasks = [];
    const tasks = new PerformanceObserver(list => { for (const entry of list.getEntries()) longTasks.push(entry.duration); });
    tasks.observe({ entryTypes: ['longtask'] });
    const samples = [];
    for (let i = 0; i < 20; i++) {
      const marker = 'Live append ' + i + '.';
      const painted = new Promise(resolve => {
        const started = performance.now();
        const limit = setTimeout(() => { watch.disconnect(); resolve(null); }, 3000);
        const watch = new MutationObserver(() => {
          if (!inner.textContent.includes(marker)) return;
          clearTimeout(limit); watch.disconnect();
          requestAnimationFrame(() => resolve(performance.now() - started));
        });
        watch.observe(inner, { childList: true, subtree: true, characterData: true });
      });
      store.applyFrame({ type: 'chat.event', event: window.__row(${json(streams[0])}, 9100000 + i, marker) });
      samples.push(await painted);
      if (samples[i] === null) break;
    }
    // Long task entries are delivered late; collect the ones still queued.
    await new Promise(resolve => setTimeout(resolve, 100));
    longTasks.push(...tasks.takeRecords().map(entry => entry.duration));
    tasks.disconnect();
    return { samples, longTasks, atLatest: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 2 };
  })()`);
  const sorted = result.samples.filter(value => value !== null).sort((a, b) => a - b);
  const held = await session.eval(`${json(streams)}.map(id => (window.PentacleChatStore.getState().eventBucketsByStream[id]?.events || [])
    .filter(event => event.daemon_seq >= 9000000).length)`);
  report.ok('both open chats still hold their long history', held[0] >= 225 && held[1] >= 205, { held });
  report.ok('every live row paints and the reader stays at the latest', sorted.length === 20 && result.atLatest, result);
  report.ok('95% of live rows paint within 100 ms', sorted.length === 20 && sorted[18] <= 100, result);
  report.ok('no repeated task over 200 ms while appending', result.longTasks.filter(ms => ms > 200).length < 2, result);
}

module.exports = { liveAppendBudget };
