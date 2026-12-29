'use strict';
const path = require('node:path');
function wrapSourceEvent(events, streamId, sourceEventId) {
  const rows = events.filter(row => row.stream_id === streamId && row.kind === 'ASSIST_TEXT'
    && String(row.event_id || row.message_id || row.daemon_seq) === String(sourceEventId));
  if (rows.length !== 1) throw new Error('fixture needs exactly one named source event');
  const text = String(rows[0].text || '');
  const source = { streamId, sourceEventId,
    longUrl: text.match(/https:\/\/example\.com\/[a-z0-9]+/i)?.[0],
    word: text.match(/(?:^|\n)(LongWord[a-z0-9]+)/i)?.[1],
    inline: text.match(/`([^`\n]+)`/)?.[1],
    href: text.match(/\[[^\]]+\]\((https:\/\/example\.com\/[a-z0-9]+)\)/i)?.[1] };
  for (const key of ['longUrl', 'word', 'inline', 'href']) {
    if (!source[key] || source[key].length < 300) throw new Error(`fixture source ${key} is missing or shorter than 300 characters`);
  }
  return source;
}

function measureWrapSource(root, source) {
  if (!root) throw new Error('fixture transcript root missing');
  const cards = [...root.querySelectorAll('.slot-chat-assistant-card')].filter(card =>
    [...card.querySelectorAll('.slot-chat-md-icode')].some(node => node.textContent === source.inline)
      && card.textContent.includes(source.longUrl) && card.textContent.includes(source.word));
  if (cards.length !== 1) throw new Error('fixture source must identify exactly one rendered card');
  const card = cards[0], box = card.getBoundingClientRect(), selection = window.getSelection();
  const records = [];
  try {
    for (const kind of ['longUrl', 'word', 'inline']) {
      let node;
      if (kind === 'inline') node = [...card.querySelectorAll('.slot-chat-md-icode')].find(n => n.textContent === source.inline)?.firstChild;
      else {
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          if (walker.currentNode.textContent === source[kind] && !walker.currentNode.parentElement.closest('pre,a,button,.slot-chat-md-icode')) {
            node = walker.currentNode; break;
          }
        }
      }
      if (!node) throw new Error(`missing exact source text ${kind}`);
      const range = document.createRange(); range.selectNodeContents(node);
      const rects = [...range.getClientRects()];
      selection.removeAllRanges(); selection.addRange(range);
      records.push({ kind, chars: node.textContent.length, lines: rects.length,
        fits: rects.every(rect => rect.left >= box.left - 1 && rect.right <= box.right + 1),
        copyExact: selection.toString() === source[kind] });
    }
    return { records, hrefExact: [...card.querySelectorAll('a')].some(a => a.getAttribute('href') === source.href && a.href === source.href),
      pageFits: document.documentElement.scrollWidth <= innerWidth + 1,
      transcriptFits: root.scrollWidth <= root.clientWidth + 1 };
  } finally { selection.removeAllRanges(); }
}

function buildWrapSourceProofScript(selector, source) {
  return `(${measureWrapSource.toString()})(document.querySelector(${JSON.stringify(selector)}),${JSON.stringify(source)})`;
}

async function waitForWrapLayout({ session, cdp, timeoutMs }, selector, width, height) {
  const { waitForValue } = require('./web_scenarios');
  const { PHONE_WIDTH } = require('../../../renderer/next/layout');
  // The viewport can resize before the stage paints the pane. Never wait on the wrap or overflow verdict.
  const sample = `(() => {
    if (innerWidth !== ${width} || innerHeight !== ${height}) return null;
    const thread = document.querySelector(${JSON.stringify(selector)});
    const pane = thread?.closest('[data-pane]');
    if (!pane || !thread.clientWidth || !thread.clientHeight) return null;
    const target = innerWidth < ${PHONE_WIDTH} ? innerWidth : parseFloat(pane.style.flexBasis);
    const actual = pane.getBoundingClientRect().width;
    if (!Number.isFinite(target) || Math.abs(actual - target) >= 1) return null;
    return [actual, thread.clientWidth, thread.clientHeight];
  })()`;
  let previous;
  await waitForValue(session, cdp, sample, size => {
    const stable = size && previous && size.every((value, index) => value === previous[index]);
    previous = size;
    return stable;
  }, { timeoutMs, intervalMs: 50, label: `chat layout at ${width}x${height}` });
}

async function wrapPasteProof(ctx) {
  const { session, report, timeoutMs } = ctx;
  const { streamId, text, fixtureId } = require('../fixtures/wrap-paste.json');
  const { openChat } = require('./root_journeys');
  await openChat(ctx, streamId);
  const thread = '[data-pane=chat] .thread';
  await session.waitFor(`!!document.querySelector('${thread} .slot-chat-md-icode')`, { timeoutMs });
  const rows = await session.eval(`window.PentacleChatStore.getState().events.filter(e => e.stream_id === '${streamId}')`);
  const reply = rows.find(e => e.kind === 'ASSIST_TEXT');
  report.ok('history returns the original unwrapped source', reply?.text === text);
  const source = wrapSourceEvent(rows, streamId, reply.event_id || reply.message_id || reply.daemon_seq);
  try {
    for (const theme of ['dark', 'light']) for (const [width, height] of [[1440, 900], [390, 844]]) {
      await session.eval(`document.documentElement.dataset.theme = '${theme}'`);
      await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await waitForWrapLayout(ctx, thread, width, height);
      const observed = await session.eval(buildWrapSourceProofScript(thread, source));
      await session.screenshot(path.join(report.dir, `wrap-${theme}-${width}.png`));
      report.ok(`named source wraps and copies exactly: ${theme} ${width}`,
        observed.records.length === 3 && observed.records.every(row => row.chars >= 300 && row.fits && row.lines > 1 && row.copyExact)
          && observed.hrefExact && observed.pageFits && observed.transcriptFits, observed);
    }
  } finally { await session.send('Emulation.clearDeviceMetricsOverride'); }
  // Exercise Chromium's native selection replacement without touching the host clipboard.
  const caption = 'wrap-paste ' + fixtureId;
  const input = '[data-pane=chat] [data-next-message]';
  await session.type(input, 'before SELECT after');
  await session.eval(`document.querySelector('${input}').setSelectionRange(7, 13)`);
  await session.send('Input.insertText', { text: caption });
  report.ok('text insertion replaces only the selected range and keeps the caret', await session.eval(`(() => {
    const input = document.querySelector('${input}');
    return input.value === 'before ${caption} after' && input.selectionStart === ${7 + caption.length};
  })()`));
}
module.exports = { wrapPasteProof, waitForWrapLayout };
