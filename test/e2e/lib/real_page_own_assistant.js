'use strict';

// First start with an own assistant, on the current app at /. The caller bootstraps
// a real daemon and passes its receipt as ctx.receipt (composite_stream_id, name,
// backend_stream_id, backend_generation). The returned proof replaces the one the
// bootstrap gate's browser half writes.
const { visit, pane, field } = require('./real_page');

const INPUT = 'Hello from my own assistant bootstrap';

async function ownAssistant(ctx) {
  const { session, report, timeoutMs, receipt } = ctx;
  const json = JSON.stringify;
  const wait = (expression, label) => session.waitFor(expression, { label, timeoutMs });
  const row = id => `window.PentacleChatStore.getState().sessions.find(item => item.stream_id === ${json(id)})`;
  await visit(ctx);
  await wait(`!!${row(receipt.composite_stream_id)} && !!${row(receipt.backend_stream_id)}`, 'assistant and its backend seat');
  const generation = await session.eval(`${row(receipt.backend_stream_id)}.session_generation`);
  report.ok('the backend seat is the bootstrapped generation', generation === receipt.backend_generation, { generation });

  if (await session.eval(`document.querySelector('${pane('assistant')}').hidden`)) {
    await session.click(`[aria-label=${json(receipt.name)}]`);
  }
  const title = pane('assistant') + ' .assistant-head > span';
  await wait(`!document.querySelector('${pane('assistant')}').hidden
    && document.querySelector('${title}').textContent === ${json(receipt.name)}`, 'the assistant under its own name');
  report.ok('the assistant pane carries the bootstrapped name', true);

  await wait(`!!document.querySelector('${field('assistant')}')`, 'the assistant composer');
  await session.type(field('assistant'), INPUT);
  await session.click(pane('assistant') + ' [data-next-send]');
  const reply = receipt.name + ': ' + INPUT;
  await session.waitFor(`document.querySelector('${pane('assistant')} .thread').textContent.includes(${json(reply)})`,
    { label: 'the published reply', timeoutMs: Math.max(timeoutMs, 30000) });
  report.ok('a send reaches the assistant and its reply is shown in the assistant pane', true, { reply });

  return { connected: true, input: INPUT, visibleReply: reply, name: receipt.name,
    composite: receipt.composite_stream_id, backend: receipt.backend_stream_id, generation };
}

module.exports = { ownAssistant };
