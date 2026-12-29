'use strict';

// The browser gate owns its disposable daemon and may synthesize a read-side
// question notification. Open the real Questions heading callback so chat
// layout scenarios can arrange panes without restoring the retired rail list.
function installLinkedChatFixture() {
  const Native = window.WebSocket;
  let socket;
  let sequence = 0;
  window.WebSocket = new Proxy(Native, {
    construct(target, args, newTarget) {
      const next = Reflect.construct(target, args, newTarget);
      if (new URL(String(args[0]), location.href).pathname.replace(/\/+$/, '') === '/cc') socket = next;
      return next;
    },
  });
  window.__fixtureOpenLinkedChat = async (streamId, visible = false) => {
    // The socket and the inventory can recover on different turns after restart.
    // Wait for prerequisites only. Never repeat the notification or the click.
    const deadline = performance.now() + 3000;
    const wait = reason => {
      if (performance.now() >= deadline) throw new Error('linked chat timeout: ' + reason);
      return new Promise(resolve => setTimeout(resolve, 50));
    };
    while (true) {
      if (socket?.readyState !== Native.OPEN) await wait('socket');
      else if (!window.PentacleChatStore?.getState().sessions?.some(row => row.stream_id === streamId)) await wait('inventory');
      else break;
    }
    const source = socket;
    const id = `browser-fixture-chat-${++sequence}`;
    const question = { question_id: id, title: 'Fixture chat link', body: 'Choose one.',
      producer_stream_id: streamId, spec_id: null, state: 'open', response_mode: 'single_choice',
      options: [{ label: 'Yes', value: 'yes' }] };
    const notice = { notification_id: id + '-notice', producer: 'agent_question.v1',
      state: 'open', title: question.title, answer_to_stream_id: streamId, question };
    const emit = notification => source.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ event: 'chat-stream:frame', args: [{ type: 'notification', notification }], fixture: true }),
    }));
    emit(notice);
    try {
      if (visible && document.querySelector('.questions-face')?.closest('[hidden]')) {
        document.querySelector('.rail [aria-label^="Questions"]').click();
      }
      const heading = () => document.querySelector(`[data-testid="next-question-heading-${id}"]`);
      if (!heading()) document.querySelector('.questions-face .nq-back')?.click();
      let selected = false;
      for (;;) {
        if (socket !== source || source.readyState !== Native.OPEN) throw new Error('linked chat lost socket');
        const link = heading();
        if (link && (!visible || !link.closest('[hidden]'))) {
          link.click();
          break;
        }
        const row = !selected && !link && document.querySelector(`[data-testid="next-question-row-${id}"]`);
        if (row) { selected = true; row.click(); continue; }
        await wait(link ? 'hidden' : 'heading');
      }
    } finally {
      emit({ ...notice, state: 'closed', question: { ...question, state: 'closed' } });
    }
    return true;
  };
}

async function openLinkedChat(session, streamId, visible = false) {
  return session.eval(`window.__fixtureOpenLinkedChat(${JSON.stringify(streamId)}, ${visible})`);
}

// The standalone chat's existing header switch remains the chat list.
async function openChatList(session, streamId = 'local:web-gate-1') {
  if (!await session.eval("!!document.querySelector('.chat-card:not([hidden]) .next-chat-title')")) {
    await openLinkedChat(session, streamId);
  }
  await session.click('.chat-card:not([hidden]) .next-chat-title');
}

module.exports = { installLinkedChatFixture, openLinkedChat, openChatList };
