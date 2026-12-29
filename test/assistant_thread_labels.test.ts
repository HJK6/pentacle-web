import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { renderAssistantInputLabels, renderAssistantThreadReply, type AssistantThreadLabel } from '../renderer/src/shared_transcript_view';

const music: AssistantThreadLabel = { id: 'thr-music', title: 'Music composer', mark: 'M2 10c2.5-6 4.5-6 6 0s3.5 6 6 0', hue: 'violet', writable: true };
const trip: AssistantThreadLabel = { id: 'thr-trip', title: 'Weekend in Taos', mark: 'M2 12c2-8 10-8 12 0', hue: 'pink', writable: false };
const parent = { text: 'Can I see both tracks together on my phone?', sourceKey: JSON.stringify(['example:assistant', 'input-1']) };
const read = (html: string) => new JSDOM(html).window.document;

test('Assistant input has a name for every thread, in order, and no empty placeholder', () => {
  assert.equal(renderAssistantInputLabels([]), '');
  const single = read(renderAssistantInputLabels([music]));
  assert.equal(single.querySelector('button')?.textContent, music.title);
  assert.equal(single.querySelector('button')?.getAttribute('data-assistant-thread-open'), music.id);
  const multiple = read(renderAssistantInputLabels([trip, music]));
  assert.deepEqual([...multiple.querySelectorAll('button')].map(b => b.getAttribute('data-assistant-thread-open')), [trip.id, music.id]);
  assert.deepEqual([...multiple.querySelectorAll('button')].map(b => b.textContent), [trip.title, music.title]);
  assert.deepEqual([...multiple.querySelectorAll('button')].map(b => b.title), [trip.title, music.title]);
  assert.equal(multiple.querySelector('path')?.getAttribute('d'), trip.mark);
  assert.equal(read(renderAssistantInputLabels([music], true)).body.textContent, music.title);
});

test('Assistant reply shows an exact quote and separate writable reply action, with unquoted name fallback', () => {
  const html = renderAssistantThreadReply(music, parent, '<p>One grid makes it easy.</p>');
  const doc = read(html);
  assert.equal(doc.querySelector('.assistant-thread-reply-header')?.textContent, '“' + parent.text + '”');
  assert.equal(doc.querySelector('[data-assistant-thread-source]')?.getAttribute('data-assistant-thread-source'), parent.sourceKey);
  const action = doc.querySelector('[data-assistant-thread-reply]');
  assert.equal(action?.getAttribute('data-assistant-thread-reply'), music.id);
  assert.equal(action?.getAttribute('aria-label'), 'Reply in ' + music.title);
  assert.equal(action?.querySelector('svg')?.getAttribute('viewBox'), '0 0 16 16');
  assert.equal(action?.querySelector('svg')?.getAttribute('aria-hidden'), 'true');
  assert.equal(action?.querySelector('path')?.getAttribute('d'), 'M6 3L2.5 6.5 6 10M2.5 6.5H9a4.5 4.5 0 0 1 4.5 4.5V13');
  assert.equal(doc.querySelector('.assistant-thread-reply-body')?.textContent, 'One grid makes it easy.');
  const fallback = read(renderAssistantThreadReply(trip, null, '<p>The cabin has Wi-Fi.</p>'));
  assert.equal(fallback.querySelector('.assistant-thread-reply-header')?.textContent, trip.title);
  assert.equal(fallback.querySelector('[data-assistant-thread-source]'), null);
  assert.equal(fallback.querySelector('[data-assistant-thread-reply]'), null);
});

test('a handed over message and its answer carry their line, escaped, and no line without the marks', () => {
  const sent = read(renderAssistantInputLabels([trip, music], true, 'key', undefined, [trip.id, music.id]));
  assert.deepEqual([...sent.querySelectorAll('button')].map(b => b.textContent), ['Sent to ' + trip.title, 'Sent to ' + music.title]);
  for (const [reached, shown] of [[[], [trip.title, music.title]], [[music.id], [trip.title, 'Sent to ' + music.title]]])
    assert.deepEqual([...read(renderAssistantInputLabels([trip, music], true, 'key', undefined, reached)).querySelectorAll('button')].map(b => b.textContent.trim()), shown);
  assert.equal(sent.querySelector('.multiple'), null);
  assert.equal(renderAssistantInputLabels([], true, 'key', undefined, []), '');
  const answer = read(renderAssistantThreadReply({ ...music, title: '<b>Bad</b>' }, { ...parent, text: '' }, '<p>Yes.</p>', 'answer', true));
  assert.equal(answer.querySelector('b'), null);
  assert.equal(answer.querySelector('.assistant-thread-reply-header')?.textContent, 'From <b>Bad</b> · Open thread');
  assert.equal(answer.querySelector('[data-assistant-thread-source]'), null, 'nothing to quote, nothing shown');
  assert.equal(read(renderAssistantThreadReply(music, { ...parent, text: '' }, '')).querySelector('[data-assistant-thread-source]'), null);
});

test('thread title, mark, source identity and quote are escaped in label markup', () => {
  const title = '<script>bad</script>';
  const doc = read(renderAssistantThreadReply({ ...music, title, mark: '"><script>bad</script>', hue: 'not-a-hue' }, { text: title, sourceKey: '" onclick="bad()' }, '<p>Answer</p>'));
  assert.equal(doc.querySelector('script'), null);
  assert.equal(doc.querySelector('[onclick]'), null);
  assert.equal(doc.querySelector('.assistant-thread-quote')?.textContent, '“' + title + '”');
  assert.equal(doc.querySelector('.assistant-thread-reply')?.getAttribute('style'), '--assistant-thread-lane:var(--dim)');
});

import * as core from '../pentacle-chat-core/src/index';
import { renderTranscriptTimelineHtml } from '../renderer/src/shared_transcript_view';
import captured from './fixtures/assistant-thread-origin-wire.json';

test('real disposable daemon history renders exact single, older quote, correction, multi and plain rows', () => {
  const stream = 'assistant:assistant';
  const a = 'thr-324c4e32b31f4f9f8578418a0a9763f8', b = 'thr-f796a3d899ab489f9f7657313af005bf';
  const labels = new Map([[a, { ...music, id: a }], [b, { ...trip, id: b }]]);
  let state: core.PentacleStreamState = { ...core.initialPentacleStreamState,
    sessions: [{ stream_id: stream, host: 'assistant', provider: 'composite', session_name: 'assistant',
      session_kind: 'assistant_composite', last_event_at: '', last_text: '', last_kind: '', draft: '',
      pending: false, working: false, online: true }] };
  const apply = (index: number) => {
    const events = captured[index].events as unknown as core.PentacleEvent[];
    state = core.applyFetchedStreamEvents(state, events, { requestedStreamId: stream });
    state = core.replaceThreadOrigins(state, stream, events);
    const detail = core.selectSessionDetail(state, stream, { visibleCount: 'all', emitRenderTelemetry: false })!;
    return read(renderTranscriptTimelineHtml(detail, undefined, { streamId: stream, assistantThreadLabels: labels }));
  };
  assert.equal(apply(1).querySelector('[data-assistant-thread-open]'), null);
  assert.equal(apply(3).querySelector('.assistant-thread-input-labels')?.textContent, music.title);
  const reply = apply(6);
  assert.ok(reply.querySelector('[data-assistant-thread-source]'));
  assert.equal(reply.querySelector('[data-assistant-thread-reply]')?.getAttribute('data-assistant-thread-reply'), a);
  const corrected = apply(7);
  assert.equal(corrected.querySelector('.assistant-thread-input-labels'), null);
  assert.equal(corrected.querySelector('[data-assistant-thread-source]'), null);
  assert.equal(corrected.querySelector('.assistant-thread-reply-header')?.textContent, music.title);
  assert.equal(apply(9).querySelector('.assistant-thread-reply'), null);
  const multi = apply(14);
  assert.deepEqual([...multi.querySelectorAll('.assistant-thread-input-labels [data-assistant-thread-open]')].map(node => node.getAttribute('data-assistant-thread-open')), [b, a]);
  assert.equal(multi.querySelector('.assistant-thread-input-labels')?.textContent, trip.title + music.title);
  assert.ok(state.events.every(event => !event.raw?.thread_origin));
});

const c = 'thr-' + 'c'.repeat(32);
test('a Home publication has a display title only on accepted history', () => {
  const { decodeThreadOrigin } = require('../pentacle-chat-core/src/services/threadOrigins.ts');
  const row = { stream_id:'fixture:assistant', daemon_seq:11, kind:'ASSIST_TEXT', message_id:'publication:11',
    raw:{ assistant_composite:true, thread_origin:{direction:'from', thread_id:c, title:'Reading plan'} } };
  assert.deepEqual(decodeThreadOrigin(row), { direction:'from', threadId:c, title:'Reading plan' });
  assert.equal(decodeThreadOrigin({...row, client_origin:true}), undefined);
  for (const title of [null, '', '  ', 12, 'two\nlines']) {
    assert.deepEqual(decodeThreadOrigin({...row,raw:{...row.raw,thread_origin:{...row.raw.thread_origin,title}}}),
      {direction:'from',threadId:c});
  }
});

test('scoped corrections revoke only named occurrences and linked quotes, keeping the independent title and color', () => {
  const stream = 'fixture:assistant', other = 'thr-' + 'd'.repeat(32);
  const session = { stream_id: stream, host: 'fixture', provider: 'composite', session_name: 'assistant',
    session_kind: 'assistant_composite', last_event_at: '', last_text: '', last_kind: '', draft: '',
    pending: false, working: false, online: true };
  const row = (daemon_seq: number, kind: string, thread_origin: object) => ({
    ...session, daemon_seq, message_id: 'p' + daemon_seq, kind, text: 'Row ' + daemon_seq,
    timestamp: '2026-12-23T07:00:00Z', publish_kind: 'prose', raw: { assistant_composite: true, thread_origin },
  });
  const parent = { stream_id: stream, daemon_seq: 1, message_id: 'p1', preview: 'One line' };
  const origin = { direction: 'from', thread_id: c, title: 'Reading plan', color_key: 'violet' };
  const events = [
    row(1, 'USER', { direction: 'for', thread_id: c }),
    { ...row(2, 'ASSIST_TEXT', { ...origin, parent }), reply_to_message_id: 'p1' },
    row(3, 'ASSIST_TEXT', origin),
    row(4, 'ASSIST_TEXT', { ...origin, thread_id: other, title: 'Another plan' }),
    row(5, 'USER', { direction: 'for', thread_ids: [c, other] }),
  ] as unknown as core.PentacleEvent[];
  let state = core.applyFetchedStreamEvents({ ...core.initialPentacleStreamState, sessions: [session] } as core.PentacleStreamState,
    events, { requestedStreamId: stream });
  state = core.replaceThreadOrigins(state, stream, events);
  const get = (seq: number) => core.selectSessionDetail(state, stream, {visibleCount:'all', emitRenderTelemetry:false})!
    .transcriptItems.find(item => item.daemonSeq === seq)?.threadOrigin;
  assert.equal((get(2) as any)?.parent.preview, parent.preview);
  assert.ok(state.events.every(event => !event.raw?.thread_origin));
  state = core.replaceThreadOrigins(state, stream, null, { sequences: new Set([1, 3]) });
  assert.equal(get(1), undefined);
  assert.deepEqual(get(2), { direction: 'from', threadId: c, title: origin.title, colorKey: 'violet' });
  assert.equal(get(3), undefined);
  state = core.replaceThreadOrigins(state, stream, null, { threadId: c });
  assert.equal(get(2), undefined);
  assert.deepEqual(get(4), { direction: 'from', threadId: other, title: 'Another plan', colorKey: 'violet' });
  assert.deepEqual(get(5), { direction: 'for', threadIds: [other] });
});

test('an answer without its quoted words takes them only from the proven original in this chat', () => {
  const stream = 'fixture:assistant', other = 'thr-' + 'd'.repeat(32), labels = new Map([[c, { ...music, id: c }]]);
  const from = { direction: 'from', threadId: c, handover: true, parent: { streamId: stream, messageId: 'p1', daemonSeq: 1 } };
  const original = { id: '1', kind: 'USER', isUser: true, tone: 'user', messageId: 'p1', daemonSeq: 1, text: ' First\n\n line ', displayRule: 'bubble:user',
    threadOrigin: { direction: 'for', threadIds: [c, other], sentThreadIds: [c] } };
  const answer = { id: '2', kind: 'ASSIST_TEXT', isUser: false, tone: 'assistant', messageId: 'p2', daemonSeq: 2, text: 'Answer', displayRule: 'bubble:assistant',
    replyToMessageId: 'p1', threadOrigin: from };
  const quote = (items: object[]) => {
    const doc = read(renderTranscriptTimelineHtml({ streamId: stream, transcriptItems: items } as never, undefined, { streamId: stream, assistantThreadLabels: labels }));
    assert.equal(doc.querySelector('.assistant-thread-reply-header [data-assistant-thread-open]')?.textContent, `From ${music.title} · Open thread`);
    assert.equal(doc.querySelector<HTMLElement>('.assistant-thread-reply-header [data-assistant-thread-open]')?.title, music.title);
    return doc.querySelector('[data-assistant-thread-source]')?.textContent;
  };
  assert.equal(quote([original, answer]), '“First line”');
  assert.equal(quote([{ ...original, text: '😀'.repeat(160) }, answer]), `“${'😀'.repeat(160)}”`);
  assert.equal(quote([{ ...original, text: '😀'.repeat(161) }, answer]), `“${'😀'.repeat(159)}…”`);
  assert.equal(quote([original, { ...answer, threadOrigin: { ...from, parent: { ...from.parent, preview: 'As sent' } } }]), '“As sent”');
  for (const [name, items] of Object.entries({
    'not in this chat': [answer], 'no words': [{ ...original, text: ' ' }, answer],
    'another number': [{ ...original, daemonSeq: 3 }, answer], 'only on this device': [{ ...original, daemonSeq: undefined }, answer],
    'another message': [{ ...original, messageId: 'p3' }, answer], 'twice': [original, { ...original, id: '3', daemonSeq: 3 }, answer],
    'not a message of the user': [{ ...original, kind: 'TOOL' }, answer], 'link taken back': [{ ...original, threadOrigin: undefined }, answer],
    'not arrived there': [{ ...original, threadOrigin: { ...original.threadOrigin, sentThreadIds: [other] } }, answer],
    'arrival not named': [{ ...original, threadOrigin: { direction: 'for', threadIds: [c] } }, answer],
    'another chat': [original, { ...answer, threadOrigin: { ...from, parent: { ...from.parent, streamId: 'fixture:other' } } }],
    'its own link taken back': [original, { ...answer, threadOrigin: { ...from, parent: undefined } }],
  })) assert.equal(quote(items), undefined, name);
});
