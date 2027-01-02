'use strict';

const {
  createBrowserRecorder,
  createVoiceTake,
  uploadVoiceBlob,
  MAX_DURATION_S,
} = require('../web_voice');
const { ALREADY_SENDING, DRAFT_CHANGED, NOT_SENT } = require('./draft_claim');
const { draftRecord } = require('./draft_records');
const documents = require('./composer_documents');

const MAX_TEXTAREA_HEIGHT = 160;
const VOICE_SAMPLE_MS = 70;
const HIDDEN_START = 'Recording did not start';
const VOICE_VISIBLE_BARS = 110;
const VOICE_BUBBLE_BARS = 22;
const IMAGES_LOADING = 'Wait for the images to finish loading before sending.';
const FILES_LOADING = 'Wait for the files to finish loading before sending.';

let captureOwner = null;
let voiceRequest = 0;

const clampLevel = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
const nowMs = env => env.performance?.now?.() ?? Date.now();

function durationLabel(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  return `${Math.floor(safe / 60)}:${String(Math.floor(safe % 60)).padStart(2, '0')}`;
}

function downsampleLevels(levels, count = VOICE_BUBBLE_BARS) {
  if (!levels.length) return Array(count).fill(0.2);
  return Array.from({ length: count }, (_, index) => {
    const first = Math.floor(index * levels.length / count);
    const last = Math.max(first + 1, Math.floor((index + 1) * levels.length / count));
    const bucket = levels.slice(first, last).map(clampLevel);
    return bucket.length ? Math.max(...bucket) : 0.2;
  });
}

function makeButton(document, className, label, marker) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.setAttribute('aria-label', label);
  button.title = label;
  if (marker) button.dataset[marker] = '';
  return button;
}

/**
 * Mount the new-web composer into a shell-owned host.
 *
 * The shell owns the shared ChatStore, `cc` bridge, transcript renderer and the
 * `drafts`, a Map or the drafts by account. `streamId` may be a string or a getter. Draft values are keyed
 * by `draftKey`, or else by the stream id, and retain text plus pending attachments across an
 * unmount. Call `cancelRecording()` before switching panes or showing terminal
 * view; `dispose()` also cancels before removing the component.
 *
 * DOM contract for the shell and styles:
 * [data-next-composer], [data-next-controls], [data-next-attach],
 * [data-next-file-input], [data-next-attachments], [data-next-message],
 * [data-next-mic], [data-next-send], [data-next-voice-panel],
 * [data-next-voice-bars], [data-next-voice-time], [data-next-voice-send],
 * [data-next-voice-cancel], and pending rows [data-next-voice-pending].
 */
function mountComposer({
  host,
  transcript,
  streamId,
  draftKey,
  drafts = new Map(),
  cc = globalThis.cc,
  chatStore = globalThis.PentacleChatStore,
  env = globalThis,
  recorder,
  recorderOptions,
  draftOnly = false,
  submitText,
  submitMedia,
  onImagesChanged,
  onSavedImageRemoved,
  onMissingChanged,
  directDrafts,
  claimSubmission,
  onClaimUnavailable,
  registered,
  replyTarget,
  onSent,
  placeholder,
  operatorDocuments = documents.operatorDocuments,
} = {}) {
  if (!host?.ownerDocument) throw new TypeError('Composer host element is required.');
  // Scoped conversations own submission and receipts. Keep session media and
  // the generic send bridge out of that path.
  const scoped = typeof submitText === 'function';
  const textOnly = draftOnly || (scoped && typeof submitMedia !== 'function');
  if (!scoped && !textOnly && (!chatStore || typeof chatStore.sendTurn !== 'function')) throw new TypeError('Shared chat store is required.');
  const document = host.ownerDocument;
  const resolveStreamId = typeof streamId === 'function' ? streamId : () => streamId;
  const initialStreamId = resolveStreamId();
  const key = String(draftKey || initialStreamId || '');
  if (!key) throw new TypeError('A stream id or draft key is required.');
  let draft = draftRecord(drafts, key, env), pictures = draft.pictures;
  const capture = recorder || createBrowserRecorder(env, recorderOptions);
  // Documents go only to a direct chat, never a thread or a reply in one, while the daemon shows the ability.
  const documentsOffered = () => !scoped && !registered && !textOnly && !replyTarget?.() && operatorDocuments?.present?.() === true;

  const element = document.createElement('div');
  element.className = 'next-composer';
  element.dataset.nextComposer = '';
  const form = document.createElement('form');
  form.className = 'next-composer-form';
  form.noValidate = true;
  const controls = document.createElement('div');
  controls.className = 'next-composer-controls';
  controls.dataset.nextControls = '';
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = documents.acceptList(documentsOffered());
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.className = 'next-composer-file-input';
  fileInput.dataset.nextFileInput = '';
  const attachmentTray = document.createElement('div');
  attachmentTray.className = 'next-composer-attachments';
  attachmentTray.dataset.nextAttachments = '';
  const attachButton = makeButton(document, 'next-composer-attach', 'Attach', 'nextAttach');
  attachButton.innerHTML = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
  const input = document.createElement('textarea');
  input.className = 'next-composer-input';
  input.rows = 1;
  input.setAttribute('aria-label', 'Message');
  input.dataset.nextMessage = '';
  if (placeholder) input.placeholder = String(placeholder);
  input.value = draft.text;
  const micButton = makeButton(document, 'next-composer-mic', 'Record voice message', 'nextMic');
  micButton.innerHTML = '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8"/></svg>';
  const sendButton = makeButton(document, 'next-composer-send', 'Send message', 'nextSend');
  sendButton.innerHTML = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><title>Send</title><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
  sendButton.hidden = true;
  sendButton.disabled = scoped;
  controls.append(fileInput, attachmentTray, attachButton, input, micButton, sendButton);

  const voicePanel = document.createElement('div');
  voicePanel.className = 'next-voice-panel';
  voicePanel.dataset.nextVoicePanel = '';
  voicePanel.hidden = true;
  form.append(controls, voicePanel);
  const error = document.createElement('div');
  error.className = 'next-composer-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const upload = document.createElement('div');
  upload.className = 'next-upload';
  upload.dataset.nextUpload = '';
  upload.setAttribute('role', 'status');
  upload.hidden = true;
  element.append(upload, form, error);
  host.appendChild(element);

  const listeners = [];
  const on = (target, type, handler) => {
    target.addEventListener(type, handler);
    listeners.push([target, type, handler]);
  };
  let disposed = false;
  let sendPending = false, uploading = false;
  let voicePhase = 'idle';
  let voiceGeneration = 0;
  let startedAt = 0;
  let tick = null;
  let levels = [];
  let recordingBars;
  let recordingTimer;
  let startInterrupted = false;
  let pendingTake = null;
  let pendingBubble = null;
  let pendingReply = null;
  let pendingVoiceGeneration = 0;
  let awaitingVoiceRow = false;
  let fileGeneration = 0;

  function currentStreamId() {
    return String(resolveStreamId() || '');
  }

  function setError(message) {
    if (disposed) return;
    error.textContent = String(message || pictures.leftOut);
    error.hidden = !error.textContent;
  }

  // Nothing newer waits in this box: no words, pictures or recording. A voice
  // message still on its way counts, unless it is the one just handed over.
  function isClear(takeId) {
    return !input.value && !pictures.items.length && (voicePhase === 'idle'
      || (voicePhase === 'sending' && !!takeId && pendingTake?.snapshot().id === takeId));
  }

  function fitInput() {
    input.style.height = 'auto';
    const measured = Math.max(0, Number(input.scrollHeight) || 0);
    const height = Math.min(MAX_TEXTAREA_HEIGHT, measured);
    input.style.height = `${height}px`;
    input.style.overflowY = measured > MAX_TEXTAREA_HEIGHT ? 'auto' : 'hidden';
  }

  function updateControls() {
    const hasText = !!input.value.trim();
    const hasAttachments = pictures.items.some(item => !item.reading);
    attachButton.hidden = textOnly;
    attachButton.disabled = textOnly;
    fileInput.disabled = textOnly;
    fileInput.accept = documents.acceptList(documentsOffered());
    sendButton.hidden = draftOnly || !(hasText || hasAttachments);
    micButton.hidden = textOnly || hasText || hasAttachments;
    micButton.disabled = textOnly || voicePhase === 'starting' || voicePhase === 'stopping'
      || voicePhase === 'sending' || voicePhase === 'cancelling'
      || !env.isSecureContext || typeof env.navigator?.mediaDevices?.getUserMedia !== 'function';
    if (!scoped) sendButton.disabled = draftOnly || sendPending || !!draft.waits;
    const warn = draft.warnOnReload && pictures.items.some(item => !item.saved);
    upload.textContent = draft.waits && (hasText || hasAttachments) ? 'Still sending'
      : warn ? 'Reloading during upload will lose this message.' : uploading ? 'Uploading' : '';
    upload.hidden = !upload.textContent;
  }

  // The draft was sent or emptied: what did not come along with it is no longer news.
  function draftGone() { const said = pictures.leftOut; pictures.forgetLeftOut(); if (said) setError(''); }

  function setDraftText(value) {
    if (draft.text && !value) draftGone();
    draft.text = String(value ?? '');
    draft.version++;
    draft.save?.();
    updateControls();
    fitInput();
  }

  function renderAttachments() {
    attachmentTray.replaceChildren();
    for (const item of pictures.items) {
      if (item.reading) continue;
      const remove = makeButton(document, 'next-composer-attachment-remove', 'Remove attachment', 'nextRemoveAttachment');
      remove.dataset.attachmentId = item.id;
      remove.textContent = '×';
      if (documents.isDocument(item)) { attachmentTray.appendChild(documents.documentChip(document, item, remove)); continue; }
      const chip = document.createElement('div');
      chip.className = 'next-composer-attachment';
      chip.dataset.attachmentId = item.id;
      const image = document.createElement('img');
      image.className = 'next-composer-attachment-preview';
      if (item.previewUrl) image.src = item.previewUrl;
      else image.hidden = true;
      image.alt = item.name || 'Attached image';
      const metadata = document.createElement('span');
      metadata.className = 'next-composer-attachment-name';
      metadata.textContent = item.name || 'image';
      chip.append(image, metadata, remove);
      attachmentTray.appendChild(chip);
    }
  }

  function removeAttachment(id) {
    const removed = pictures.items.find(item => item.id === id);
    if (!removed) return;
    setError('');
    pictures.drop([removed]);
    if (removed.saved) onSavedImageRemoved?.(); else onMissingChanged?.();
    draft.save?.();
  }

  async function addFiles(files, { picked = false } = {}) {
    if (textOnly || !files?.length) return;
    pictures.attachedAgain(Array.from(files));
    setError('');
    await pictures.pick(files, { offered: documentsOffered(), picked });
  }

  async function uploadAttachments(items, own = draft) {
    if (!items.some(item => !item.saved)) return items.map(item => item.saved);
    if (own === draft) { uploading = true; updateControls(); }
    try { return await uploadItems(items, own); }
    finally { if (own === draft) { uploading = false; updateControls(); } }
  }

  function checkAccount(own) {
    if (drafts.get(key) !== own) throw new Error(NOT_SENT);
  }

  async function uploadItems(items, own) {
    const uploaded = [];
    for (const item of items) {
      if (item.saved) { uploaded.push(item.saved); continue; }
      checkAccount(own);
      if (documents.isDocument(item)) { uploaded.push(await documents.uploadDocument(cc, item)); continue; }
      if (typeof cc?.chatUploadBlob !== 'function') throw new Error(NOT_SENT);
      const result = await cc.chatUploadBlob({ dataBase64: item.dataBase64, sizeHintBytes: item.bytes });
      if (!result?.ok || !result.blob_sha) throw new Error(result?.error || NOT_SENT);
      const key = String(result.blob_sha).toLowerCase();
      uploaded.push({
        key, mime: item.mime, width: item.width, height: item.height,
        bytes: item.bytes, sha256: key, uri: item.previewUrl, name: item.name,
      });
    }
    return uploaded;
  }

  async function sendText() {
    if (disposed || draftOnly) return;
    if (scoped) {
      if (sendButton.disabled || sendPending) return;
      if (pictures.reading()) { setError(IMAGES_LOADING); return; }
      if (!pictures.items.length) {
        if (input.value.trim()) await submitText(input.value);
        return;
      }
      const images = pictures.items.slice(), version = draft.version, caption = input.value;
      const release = claimSubmission(caption);
      if (!release) { await onClaimUnavailable(); return; }
      sendPending = true;
      setError('');
      if (images.some(item => !item.saved)) { pictures.trySend(); onMissingChanged?.(); }
      input.value = draft.text = '';
      fitInput();
      try {
        const attachments = await uploadAttachments(images);
        if (disposed || version !== draft.version || images.some(item => !pictures.items.includes(item))) throw new Error(DRAFT_CHANGED);
        const saved = await submitMedia(caption, { attachments }, undefined,
          message => pictures.carry(images, message), release);
        if (!saved) throw new Error(NOT_SENT);
      } catch (reason) {
        release();
        if (!disposed && caption) {
          input.value = [caption, input.value].filter(Boolean).join('\n');
          input.dispatchEvent(new document.defaultView.Event('input'));
        }
        setError(reason.message || NOT_SENT);
      } finally { release(); sendPending = false; }
      return;
    }
    const stream = currentStreamId();
    const literal = input.value;
    if (!sendPending && pictures.reading()) {
      setError(pictures.items.some(item => item.reading && documents.isDocument(item)) ? FILES_LOADING : IMAGES_LOADING);
      return;
    }
    const attachments = pictures.items.slice(), own = draft;
    const refuse = message => own === draft ? setError(message) : own.pictures.say(message);
    if (sendPending || draft.waits || (!literal.trim() && !attachments.length)) return;
    if (!stream) { setError('Select a connected chat before sending.'); return; }
    // The line this message answers is fixed here: a later label is another message's.
    const reply = replyTarget?.();
    if (reply && (reply.refused || !reply.connected())) return;
    if (attachments.some(documents.isDocument) && !documentsOffered()) { setError(documents.UNAVAILABLE); return; }
    const session = chatStore.getState?.()?.sessions?.find(item => item.stream_id === stream);
    const generation = session?.session_generation;
    const text = session?.session_kind === 'assistant_composite' ? literal : literal.trim();
    const { claim } = own;
    const turn = (!attachments.length || !claim.held) && claim.reserve(literal);
    const release = turn?.release;
    if (!release) {
      setError(ALREADY_SENDING);
      await claim.settled();
      if (error.textContent === ALREADY_SENDING) setError('');
      return;
    }
    // Detach just this tap. A late answer must never clear the next edit.
    own.text = ''; own.version++;
    const versionAtSend = own.version;
    own.pictures.say();
    let handedOff = false, optimisticId, kept = null, settled = false;
    sendPending = !!attachments.length;
    setError('');
    updateControls();
    const finish = accepted => {
      const refused = release(accepted);
      if (refused) {
        own.text = [refused, own.text].filter(Boolean).join('\n');
        own.version++; own.pictures.say();
      }
      own.save?.();
      if (own !== draft) return;
      sendPending = false;
      if (!disposed) updateControls();
    };
    const admitted = () => {
      if (settled) return;
      settled = true;
      own.pictures.drop(attachments, true);
      if (own === draft) draftGone(); else own.pictures.forgetLeftOut();
      finish(true);
      queueMicrotask(() => onSent?.(optimisticId, isClear(), reply));
    };
    const putBack = () => {
      if (settled) return;
      settled = true;
      finish(false);
      return true;
    };
    try {
      if (turn?.ahead) await turn.ahead;
      if (registered) await registered.verify();
      if (reply && !await reply.check()) { reply.connected(); return; }
      if (attachments.some(item => !item.saved)) {
        own.pictures.trySend();
        if (directDrafts) kept = await directDrafts.keep(key, own); else own.save?.();
      }
      const descriptors = await uploadAttachments(attachments, own);
      checkAccount(own);
      if (generation && !chatStore.getState().sessions?.some(row =>
        row.stream_id === stream && row.session_generation === generation && !row.closed && !row.closed_at && row.status !== 'closed'))
        throw new Error(NOT_SENT);
      optimisticId = registered ? chatStore.sendTurn(stream, text, descriptors, { registered: {
        verify: registered.verify,
        onAdmitted: admitted,
        onRefused(error) { const returned = putBack(); refuse(error?.message || NOT_SENT); return returned; },
      } }) : reply ? chatStore.sendTurn(stream, text, descriptors, { reply_to_message_id: reply.messageId, registered: { verify: reply.verify, waits: true }, ...(kept?.request && { identity: { requestId: kept.request } }) })
        : chatStore.sendTurn(stream, text, descriptors, ...(kept?.request ? [{ identity: { requestId: kept.request } }] : []));
      if (!optimisticId) throw new Error(NOT_SENT);
      if (registered) handedOff = true;
      else {
        kept?.leaves(literal, attachments.map(({ name }) => ({ name })), versionAtSend === own.version
          && attachments.every(item => own.pictures.items.includes(item)));
        admitted(); kept?.follow(optimisticId); kept = null;
      }
    } catch (reason) {
      kept?.failed();
      refuse(reason instanceof Error ? reason.message : String(reason || NOT_SENT));
    } finally {
      if (!handedOff) putBack();
    }
  }

  function makeRecordingPanel() {
    voicePanel.replaceChildren();
    voicePanel.hidden = false;
    voicePanel.setAttribute('aria-live', 'off');
    const label = document.createElement('span');
    label.className = 'next-voice-sr-only';
    label.textContent = 'Recording';
    const cancel = makeButton(document, 'next-voice-cancel', 'Cancel recording', 'nextVoiceCancel');
    cancel.textContent = '×';
    const dot = document.createElement('span');
    dot.className = 'next-voice-recording-dot';
    dot.setAttribute('aria-hidden', 'true');
    recordingTimer = document.createElement('span');
    recordingTimer.className = 'next-voice-time';
    recordingTimer.setAttribute('role', 'timer');
    recordingTimer.dataset.nextVoiceTime = '';
    recordingTimer.textContent = '0:00';
    recordingBars = document.createElement('div');
    recordingBars.className = 'next-voice-bars';
    recordingBars.dataset.nextVoiceBars = '';
    recordingBars.setAttribute('aria-hidden', 'true');
    const send = makeButton(document, 'next-voice-send', 'Send voice message', 'nextVoiceSend');
    send.innerHTML = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
    voicePanel.append(label, cancel, dot, recordingTimer, recordingBars, send);
    controls.hidden = true;
    cancel.addEventListener('click', () => { void cancelRecording(); });
    send.addEventListener('click', () => { void finishVoice(); });
  }

  function makeStartingPanel() {
    voicePanel.replaceChildren();
    voicePanel.hidden = false;
    voicePanel.setAttribute('aria-live', 'polite');
    const label = document.createElement('span');
    label.className = 'next-voice-status';
    label.textContent = 'Requesting microphone…';
    const cancel = makeButton(document, 'next-voice-cancel', 'Cancel recording', 'nextVoiceCancel');
    cancel.textContent = '×';
    voicePanel.append(label, cancel);
    controls.hidden = true;
    cancel.addEventListener('click', () => { void cancelRecording(); });
  }

  function drawSample() {
    if (voicePhase !== 'recording') return;
    const reading = capture.poll?.() || {};
    const durationMs = Math.max(0, Number(reading.durationMs ?? (nowMs(env) - startedAt)) || 0);
    const level = clampLevel(reading.level ?? 0);
    levels.push(level);
    const bar = document.createElement('span');
    bar.className = 'next-voice-bar';
    bar.dataset.nextVoiceBar = '';
    bar.dataset.sample = String(levels.length - 1);
    bar.style.height = `${Math.max(1, Math.round(level * 26))}px`;
    recordingBars.appendChild(bar);
    while (recordingBars.children.length > VOICE_VISIBLE_BARS) recordingBars.firstElementChild.remove();
    const visible = Array.from(recordingBars.children);
    visible.forEach((item, index) => { item.style.opacity = String(0.2 + 0.8 * (index + 1) / visible.length); });
    recordingTimer.textContent = durationLabel(durationMs / 1000);
    if (reading.interrupted) void finishVoice('interrupted');
    else if (durationMs / 1000 >= MAX_DURATION_S) void finishVoice('limit');
  }

  function clearRecordingTimer() {
    if (tick != null) env.clearInterval(tick);
    tick = null;
  }

  function clearInterruptions() {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    capture.setInterruptionHandler?.(null);
  }

  function releaseCapture() {
    if (captureOwner === owner) {
      captureOwner = null;
      owner.release?.();
      owner.release = null;
    }
  }

  function clearPendingBubble() {
    pendingBubble?.remove();
    pendingBubble = null;
  }

  function restoreComposer() {
    clearRecordingTimer();
    clearInterruptions();
    voicePhase = 'idle';
    voicePanel.hidden = true;
    voicePanel.replaceChildren();
    controls.hidden = false;
    recordingBars = recordingTimer = null;
    updateControls();
  }

  function renderPendingBubble(state, interrupted = false) {
    clearPendingBubble();
    const mount = transcript || host;
    const bubble = document.createElement('div');
    bubble.className = 'next-voice-pending';
    bubble.dataset.nextVoicePending = '';
    bubble.setAttribute('role', 'status');
    const caption = document.createElement('div');
    caption.className = 'next-voice-pending-caption';
    const status = document.createElement('span');
    status.className = 'next-voice-status';
    status.dataset.nextVoiceStatus = '';
    status.textContent = state.status === 'failed' ? 'Failed to send' : 'Sending';
    caption.appendChild(status);
    const bars = document.createElement('div');
    bars.className = 'next-voice-pending-bars';
    bars.setAttribute('aria-hidden', 'true');
    for (const level of downsampleLevels(state.levels || [])) {
      const bar = document.createElement('span');
      bar.className = 'next-voice-pending-bar';
      bar.dataset.nextVoiceBar = '';
      bar.style.height = `${Math.max(2, Math.round(level * 22))}px`;
      bar.style.opacity = String(0.4 + clampLevel(level) * 0.6);
      bars.appendChild(bar);
    }
    const duration = document.createElement('span');
    duration.className = 'next-voice-pending-duration';
    duration.dataset.nextVoiceDuration = '';
    duration.textContent = durationLabel(state.durationS);
    bubble.append(caption, bars, duration);
    if (interrupted) {
      const note = document.createElement('span');
      note.className = 'next-voice-interrupted';
      note.textContent = `interrupted at ${durationLabel(state.durationS)}`;
      bubble.appendChild(note);
    }
    if (state.status === 'failed') {
      const detail = document.createElement('span');
      detail.className = 'next-voice-error';
      detail.textContent = state.error || NOT_SENT;
      const retry = makeButton(document, 'next-voice-retry', 'Retry voice message', 'nextVoiceRetry');
      retry.textContent = 'Retry';
      retry.addEventListener('click', () => { if (!pendingReply || pendingReply.connected()) void pendingTake?.run(); });
      const discard = makeButton(document, 'next-voice-discard', 'Discard voice message', 'nextVoiceDiscard');
      discard.textContent = '×';
      discard.addEventListener('click', () => { void cancelRecording(); });
      bubble.append(detail, retry, discard);
    }
    mount.appendChild(bubble);
    pendingBubble = bubble;
  }

  function onVoiceState(state, generation, interrupted, reply) {
    if (generation !== pendingVoiceGeneration || disposed) return;
    if (state.status === 'sent' && awaitingVoiceRow) return;
    if (state.status === 'sent' || state.status === 'discarded') {
      awaitingVoiceRow = false;
      pendingTake = null;
      clearPendingBubble();
      restoreComposer();
      if (state.status === 'sent' && !scoped) onSent?.(state.optimisticId, isClear(), reply);
      return;
    }
    if (state.status === 'failed') awaitingVoiceRow = false;
    voicePhase = 'sending';
    micButton.disabled = true;
    renderPendingBubble(state, interrupted);
  }

  function onVisibilityChange() {
    if (document.hidden && voicePhase === 'recording') void finishVoice('interrupted');
    else if (voicePhase === 'starting') capture.recheck?.();
  }

  async function startVoice() {
    if (textOnly) return;
    if (disposed || ['starting', 'recording', 'stopping', 'sending', 'cancelling'].includes(voicePhase)) return;
    if (!env.isSecureContext || typeof env.navigator?.mediaDevices?.getUserMedia !== 'function') {
      setError('Microphone recording is unavailable in this browser.');
      return;
    }
    const target = currentStreamId();
    if (!target) { setError('Select a connected chat before recording.'); return; }
    if (replyTarget?.()?.refused) return;
    const request = ++voiceRequest;
    const previous = captureOwner;
    if (previous && previous !== owner) {
      const generation = voiceGeneration;
      try { await previous.stopForHandoff(); } catch (error) {
        if (request === voiceRequest) setError(error.message || 'Unable to stop the other recording.');
        return;
      }
      if (disposed || request !== voiceRequest || generation !== voiceGeneration) return;
    }
    setError('');
    // Until a new page, a chat that was spoken to is not taken for an unused one.
    draft.recorded = true;
    captureOwner = owner;
    owner.released = new Promise(resolve => { owner.release = resolve; });
    voicePhase = 'starting';
    const generation = ++voiceGeneration;
    startInterrupted = false;
    let hidden = false;
    // Nothing records unseen, or for a box that is gone or was cancelled.
    const allowed = () => {
      if (generation !== voiceGeneration) return false;
      hidden ||= document.hidden;
      return !hidden;
    };
    makeStartingPanel();
    micButton.disabled = true;
    const interrupted = () => {
      if (voicePhase === 'starting') startInterrupted = true;
      else if (voicePhase === 'recording') void finishVoice('interrupted');
    };
    capture.setInterruptionHandler?.(interrupted);
    document.addEventListener('visibilitychange', onVisibilityChange);
    try {
      await capture.start(allowed);
      if (!allowed()) {
        await capture.discard();
        releaseCapture();
        restoreComposer();
        if (hidden) setError(HIDDEN_START);
        return;
      }
      voicePhase = 'recording';
      startedAt = nowMs(env);
      levels = [];
      makeRecordingPanel();
      tick = env.setInterval(drawSample, VOICE_SAMPLE_MS);
      if (startInterrupted) void finishVoice('interrupted');
    } catch (reason) {
      if (generation !== voiceGeneration) {
        releaseCapture();
        restoreComposer();
        return;
      }
      releaseCapture();
      restoreComposer();
      setError(hidden ? HIDDEN_START : reason instanceof Error ? reason.message : 'Voice recording failed.');
    }
  }

  async function finishVoice(reason = 'tap') {
    if (voicePhase !== 'recording') return;
    const generation = voiceGeneration, reply = replyTarget?.();
    clearRecordingTimer();
    clearInterruptions();
    voicePhase = 'stopping';
    const recordedLevels = levels.slice();
    const durationMs = Math.max(0, nowMs(env) - startedAt);
    voicePanel.hidden = true;
    controls.hidden = false;
    updateControls();
    try {
      const audio = await capture.stop();
      if (generation !== voiceGeneration) {
        releaseCapture();
        restoreComposer();
        return;
      }
      releaseCapture();
      const durationS = Math.max(1, Math.min(MAX_DURATION_S, Number(audio.durationS) || durationMs / 1000));
      const origin = currentStreamId();
      const takeId = env.crypto?.randomUUID?.() || `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const interrupted = reason === 'interrupted';
      const pending = { status: 'transcribing', levels: recordedLevels, durationS, interrupted };
      pendingVoiceGeneration = generation;
      spoken = ''; heardAgain = false;
      pendingReply = reply;
      const verified = async () => {
        const guard = registered || reply;
        if (guard) await guard.verify();
        // It can be discarded while a reply waits for the connection.
        if (reply && generation !== voiceGeneration) throw new Error('Recording discarded.');
      };
      renderPendingBubble(pending, interrupted);
      const chat = registered?.verify.registration;
      pendingTake = createVoiceTake({
        ...audio, levels: recordedLevels, durationS, interrupted, streamId: origin, id: takeId, replyToMessageId: reply?.messageId,
        ...(chat && { expectedChat: { thread_id: chat.threadId, generation: chat.generation } }),
      }, {
        upload: async blob => { if (reply) await verified(); return uploadVoiceBlob(cc, blob); },
        transcribe: payload => cc.chatTranscribeBlob(payload),
        send: scoped ? ({ text, meta }) => {
          heard(text);
          awaitingVoiceRow = true;
          return submitMedia(text, meta, takeId, () => {
            if (disposed || generation !== voiceGeneration) return;
            awaitingVoiceRow = false;
            clearPendingBubble();
            if (pendingTake?.snapshot()?.status === 'sent') { pendingTake = null; restoreComposer(); }
          });
        }
          : async ({ streamId: target, text, meta, identity }) => {
            heard(text);
            await verified();
            return chatStore.sendTurn(target, text, [], { meta, identity, ...(registered && { registered }),
              ...(reply && { reply_to_message_id: reply.messageId, registered: { verify: reply.verify, waits: true } }) });
          },
        telemetry: (event, tags) => env.PentacleChatCore?.logTelemetry?.(event, tags),
        commit: scoped ? undefined : async unit => {
          await verified();
          return cc.chatOutboundCommit?.(unit);
        },
        outcome: operationId => cc.chatOutboundGet?.(operationId),
        cancel: operationId => cc.chatOutboundCancel?.(operationId),
        origin: target => {
          const current = chatStore.getState?.()?.sessions?.find(item => item.stream_id === target);
          return current ? { generation: current.session_generation, composite: current.session_kind === 'assistant_composite' } : null;
        },
        clientBuild: 'pentacle-web',
        onState: state => onVoiceState(state, generation, interrupted, reply),
      });
      voicePhase = 'sending';
      micButton.disabled = true;
      const held = reply && (reply.refused ? NOT_SENT : reply.connected() ? '' : NOT_SENT);
      if (held) { renderPendingBubble({ ...pending, status: 'failed', error: held }, interrupted); return; }
      await pendingTake.run();
      const result = pendingTake?.snapshot?.();
      if (result?.status === 'failed') renderPendingBubble(result, interrupted);
    } catch (error) {
      if (generation !== voiceGeneration) {
        releaseCapture();
        restoreComposer();
        return;
      }
      if (disposed) return;
      releaseCapture();
      restoreComposer();
      setError(error instanceof Error ? error.message : 'Voice recording failed.');
    }
  }

  // The words of the present recording. In a box that is about to close they stay instead of being sent.
  let spoken = '', closing = false, heardAgain = false;
  function heard(text) { spoken = text; if (closing) throw new Error(NOT_SENT); }
  // True while a recording or a message is still on its way. Words that were not sent join the draft first.
  function leaving() {
    const status = pendingTake?.snapshot().status;
    closing = !['idle', 'cancelling'].includes(voicePhase);
    if (closing && status === 'failed' && spoken) {
      input.value = [input.value, spoken].filter(Boolean).join('\n'); spoken = '';
      input.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
      void cancelRecording();
      return false;
    }
    if (status === 'failed' && !heardAgain) { heardAgain = true; void pendingTake.run(); }
    return (closing && status !== 'sent') || sendPending || draft.claim.held;
  }

  async function cancelRecording() {
    if (voicePhase === 'cancelling') return;
    const phase = voicePhase;
    voiceGeneration++;
    clearRecordingTimer();
    clearInterruptions();
    voicePhase = 'cancelling';
    const take = pendingTake;
    awaitingVoiceRow = false;
    pendingTake = null;
    take?.discard();
    clearPendingBubble();
    if (phase === 'recording') {
      try { await capture.discard(); }
      finally { releaseCapture(); restoreComposer(); }
    } else if (phase === 'starting' || phase === 'stopping') {
      // The pending start/stop owns recorder cleanup and checks the generation.
      capture.recheck?.();
      voicePanel.hidden = true;
      voicePanel.replaceChildren();
      controls.hidden = false;
      updateControls();
    } else {
      releaseCapture();
      restoreComposer();
    }
  }

  const owner = {
    async stopForHandoff() {
      const released = owner.released;
      await cancelRecording();
      await released;
    },
  };
  on(input, 'input', () => { setError(''); setDraftText(input.value); });
  on(input, 'paste', event => {
    const clipboard = event.clipboardData;
    const files = Array.from(clipboard?.items || [])
      .filter(item => item.kind === 'file' && item.type.toLowerCase().startsWith('image/'))
      .map(item => item.getAsFile()).filter(Boolean);
    if (!files.length) files.push(...Array.from(clipboard?.files || [])
      .filter(file => file.type.toLowerCase().startsWith('image/')));
    // Leave the textarea's native text paste and undo behavior intact.
    if (files.length) void addFiles(files);
  });
  on(input, 'keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!event.repeat) void sendText();
    }
  });
  on(form, 'submit', event => { event.preventDefault(); void sendText(); });
  on(sendButton, 'click', () => { void sendText(); });
  // A reply label can come or go without a redraw here.
  on(attachButton, 'click', () => { if (!textOnly) { fileInput.accept = documents.acceptList(documentsOffered()); fileInput.click(); } });
  on(fileInput, 'change', () => {
    const selected = fileInput.files;
    const generation = ++fileGeneration;
    void addFiles(selected, { picked: true }).finally(() => {
      if (generation === fileGeneration) fileInput.value = '';
    });
  });
  on(attachmentTray, 'click', event => {
    const remove = event.target?.closest?.('[data-next-remove-attachment]');
    if (remove && attachmentTray.contains(remove)) removeAttachment(remove.dataset.attachmentId || '');
  });
  on(micButton, 'click', () => { void startVoice(); });

  renderAttachments();
  fitInput();
  updateControls();

  const showDraft = message => {
    if (input.value !== draft.text) input.value = draft.text;
    renderAttachments(); updateControls(); fitInput();
    if (message || pictures.leftOut) setError(message);
    onImagesChanged?.();
  };
  let unwatch = pictures.watch(showDraft);
  const unwatchDocuments = operatorDocuments?.subscribe?.(updateControls);
  setError(pictures.takeNotice());
  void directDrafts?.recover(key);
  const unwatchAccount = drafts.watch?.(() => {
    if (drafts.get(key) === draft) return;
    unwatch();
    draft = draftRecord(drafts, key, env); pictures = draft.pictures;
    unwatch = pictures.watch(showDraft);
    sendPending = false; uploading = false;
    setError(pictures.takeNotice()); showDraft();
  });

  return {
    element,
    focus() { input.focus(); },
    // Update only this mounted editor; no synthetic input event or persistence.
    // A recovered draft persists uploaded references only, never local preview URLs.
    savedImages() { return pictures.items.flatMap(item => item.saved ? [item.saved] : []); },
    setSavedImages(images) { if (scoped) pictures.restore(images); },
    setText(value) { input.value = String(value ?? ''); setDraftText(input.value); },
    setPlaceholder(value) {
      if (input.placeholder === value) return;
      input.placeholder = value;
      // The words can wrap in an empty box. While a recording or another view covers it, it has no height to measure.
      if (!input.value && input.scrollHeight) fitInput();
    },
    isClear,
    // 'running' until its Stop, 'stopped' while it is saved, sent or kept for Retry.
    recording: () => ['idle', 'cancelling'].includes(voicePhase) ? '' : ['starting', 'recording'].includes(voicePhase) ? 'running' : 'stopped',
    cancelRecording,
    leaving,
    picture: () => composerPicture(host),
    // A box filled while it was covered had no height to measure.
    fit: fitInput,
    async dispose() {
      if (disposed) return;
      unwatch(); unwatchDocuments?.(); unwatchAccount?.();
      await cancelRecording();
      disposed = true;
      for (const [target, type, handler] of listeners) target.removeEventListener(type, handler);
      listeners.length = 0;
      element.remove();
      releaseCapture();
    },
    snapshot() {
      return { streamId: currentStreamId(), voicePhase, draft: draft.text, attachmentCount: pictures.items.length };
    },
  };
}

// One recording runs at a time on the page. Another part of the page that records (the review
// feedback box) takes the microphone by the rule the composers follow: the current owner is
// stopped first, and the new owner releases it when it is done.
// The newest claim wins: false when another one came while the microphone was still closing.
async function claimCapture(owner) {
  const request = ++voiceRequest;
  const previous = captureOwner;
  if (previous && previous !== owner) await previous.stopForHandoff();
  if (request !== voiceRequest) return false;
  captureOwner = owner;
  owner.released = new Promise(resolve => { owner.release = resolve; });
  return true;
}

function releaseCaptureOwner(owner) {
  if (captureOwner !== owner) return;
  captureOwner = null;
  owner.release?.();
  owner.release = null;
}

// A still copy of the message box: nothing in it can be used, found or read aloud.
function composerPicture(host) {
  const copy = host.cloneNode(true), fields = [...host.querySelectorAll('textarea')];
  copy.inert = true; copy.setAttribute('inert', ''); copy.setAttribute('aria-hidden', 'true');
  for (const [index, field] of [...copy.querySelectorAll('textarea')].entries()) { field.value = fields[index].value; field.tabIndex = -1; }
  for (const node of [copy, ...copy.querySelectorAll('*')]) for (const { name } of [...node.attributes])
    if (name === 'id' || name.startsWith('data-')) node.removeAttribute(name);
  return copy;
}
// The same still copy before there is a box: it keeps the room of an empty one.
function emptyComposerPicture(mount, { placeholder, media = false }) {
  const host = mount.cloneNode(false);
  host.hidden = false; mount.before(host);
  const box = mountComposer({ host, draftKey: 'picture', placeholder, env: mount.ownerDocument.defaultView, submitText() {}, ...(media && { submitMedia() {} }) });
  const picture = composerPicture(host);
  host.remove(); void box.dispose();
  return picture;
}
module.exports = {
  mountComposer,
  emptyComposerPicture,
  claimCapture,
  releaseCaptureOwner,
  durationLabel,
  downsampleLevels,
  MAX_TEXTAREA_HEIGHT,
  VOICE_SAMPLE_MS,
  HIDDEN_START,
  VOICE_VISIBLE_BARS,
  VOICE_BUBBLE_BARS,
};
