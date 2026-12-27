'use strict';

// Shared steps for scenarios on the current app at /. Opening a chat uses the
// linked-question fixture that web_gate.js installs on every new document.
const { openLinkedChat } = require('./next_linked_chat');

const json = JSON.stringify;
const home = ctx => new URL('/', ctx.url).href;
const pane = seat => `[data-pane=${seat}]`;
const field = seat => pane(seat) + ' [data-next-message]';

async function visit(ctx) {
  const { session, timeoutMs } = ctx;
  const url = home(ctx);
  await session.eval('window.__previousDocument = true');
  await session.send('Page.navigate', { url });
  await session.waitFor(`!window.__previousDocument && location.href === ${json(url)} && !!document.querySelector('.next-app')
    && window.cc.getChatStreamState().then(s => s.connected)`, { timeoutMs, label: 'the current app, connected' });
}

async function openChat(ctx, streamId, seat = 'chat') {
  const { session, timeoutMs } = ctx;
  await session.waitFor(`typeof window.__fixtureOpenLinkedChat === 'function'
    && !!window.PentacleChatStore?.getState().sessions.some(row => row.stream_id === ${json(streamId)})`,
  { timeoutMs, label: 'linked-chat fixture and ' + streamId });
  await openLinkedChat(session, streamId);
  await session.waitFor(`!document.querySelector('${pane(seat)}').hidden
    && document.querySelector('${pane(seat)} .thread-inner').dataset.streamId === ${json(streamId)}`,
  { timeoutMs, label: streamId + ' open in ' + seat });
}

async function closeChat(ctx, seat = 'chat') {
  const { session, timeoutMs } = ctx;
  await session.click(pane(seat) + ' .card-head [aria-label="Close"]');
  await session.waitFor(`document.querySelector('${pane(seat)}').hidden`, { timeoutMs, label: seat + ' closed' });
}

module.exports = { home, pane, field, visit, openChat, closeChat };
