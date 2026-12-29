'use strict';

// Ledger delivery behind the Chat pane's own editor, with its authorized outbox and actions.
const { createThreadRecordRecovery } = require('./thread_record_recovery');
const { threadMedia, closedDecision } = require('../../pentacle-chat-core/src/services/threadRecord.ts');
const { mountDeliveryRow, mountDeliveryWorking } = require('./delivery_controls');
const { ALREADY_SENDING, DRAFT_CHANGED, NOT_SENT } = require('./draft_claim');
const { createDraftPictures } = require('./draft_records');

async function mountLedgerComposer(host, { compose, thread, outbox, draftQueue, actions, makeIntent, getShow, isCurrent, isCurrentRead = isCurrent,
  leadChange, reopen, transcriptHost,
  cc, mediaEnabled = false, recordEnabled = false, pendingEnabled = false, onSends = () => {}, onSaved = () => {}, onReply = () => {}, onDelivery = () => {}, acquirePreparation = async () => () => {}, env = host.ownerDocument.defaultView, pictures = createDraftPictures(env), recorderOptions, confirmationReads, latestRead }) {
  if (typeof compose !== 'function' || !thread?.id || !outbox || !draftQueue || !actions || typeof makeIntent !== 'function' || typeof getShow !== 'function'
      || typeof isCurrent !== 'function' || typeof isCurrentRead !== 'function' || typeof acquirePreparation !== 'function') throw new TypeError('Thread composer dependencies required');
  let draft = await draftQueue.load(thread.id, outbox);
  const restored = await actions.restore(thread.id);
  if (draft.resumeId) {
    // An earlier version put a refused message back into the box. It has its own row with Retry.
    const held = (await outbox.records.list(thread.id)).find(item => item.intent.request_id === draft.resumeId)?.intent;
    if (held?.input === draft.text && JSON.stringify(threadMedia(held).attachments) === JSON.stringify(threadMedia({ attachments: draft.attachments }).attachments)) {
      draft = { text: '', version: await draftQueue.save(thread.id, '') };
    }
  }
  // The messages this device holds, once a picture may have left with one. Their pictures leave the draft.
  async function storedMessages() {
    if (!pictures.carried()) return [];
    const rows = await outbox.records?.list(thread.id).catch(() => []) ?? [];
    const ids = rows.filter(row => row.state !== 'draft').map(row => row.intent.request_id);
    pictures.left(ids);
    return ids;
  }
  await storedMessages();
  if (isCurrentRead() !== true) throw new Error('Thread scope unavailable');
  const drafts = new Map([[`thread:${thread.id}`, { text: draft.text ?? '', version: 0, pictures }]]);
  const transcript = transcriptHost || host.parentElement?.querySelector('.threads-history');
  const ownVoice = transcriptHost ? null : host.ownerDocument.createElement('div'), claim = draftQueue.claim(thread.id);
  if (ownVoice) ownVoice.className = 'voice-host';
  const composer = compose({ host, transcript: transcriptHost || (transcript ? ownVoice : undefined), cc, streamId: mediaEnabled ? `thread:${thread.id}` : '', draftKey: `thread:${thread.id}`, drafts,
    placeholder: `Message ${thread.title}`, env, recorderOptions, submitText: submit,
    submitMedia: mediaEnabled ? submit : undefined, claimSubmission: claim.take, onClaimUnavailable: settleDuplicate, onImagesChanged: () => update(), onSavedImageRemoved: () => changed(), onMissingChanged: () => void saveMissing() });
  if (ownVoice) transcript?.append(ownVoice);
  const input = host.querySelector('[data-next-message]');
  const send = host.querySelector('[data-next-send]');
  const status = host.ownerDocument.createElement('span'); status.setAttribute('aria-live', 'polite');
  const recovery = host.ownerDocument.createElement('div'); recovery.setAttribute('aria-label', 'Pending thread inputs');
  recovery.className = 'thread-recovery';
  const again = host.ownerDocument.createElement('button'); again.type = 'button'; again.textContent = 'Try again';
  status.className = 'next-working';
  host.append(status, again, recovery);
  const sendAction = async event => {
    const button = event.target.closest('.slot-chat-send-retry,.slot-chat-send-discard');
    if (!button || button.disabled || !records) return;
    button.disabled = true;
    try { await records.act(button.dataset.optimisticId, button.matches('.slot-chat-send-discard')); }
    catch { /* The message keeps its buttons. */ }
    finally { button.disabled = false; }
  };
  transcript?.addEventListener('click', sendAction);
  const working = mountDeliveryWorking(host, env);
  const onWorking = id => working.update(id);
  let records;
  // The stored revision a Send takes. None is left once a message has taken it.
  let pending = draft.version ? Promise.resolve(draft.version) : null, disposed = false, sending = false, storageFailed = draft.failed === true;
  let draftVersion = 0, attemptedVersion = -1, sendGeneration = 0, failed = false, waiting = false;
  let submittingVersion;
  let voiceHandoff;
  let statusChecks = new Map(), recoveryRevision = 0;
  // Messages stored by this box whose first try is still on its way.
  const leaving = new Set();
  function announce() {
    status.textContent = failed ? NOT_SENT : waiting || sending ? ALREADY_SENDING : '';
  }
  const usable = () => !disposed && isCurrent() === true;
  const readable = () => !disposed && isCurrentRead() === true;
  async function refreshRecovery() {
    const ticket = ++recoveryRevision;
    const saved = await actions.restore(thread.id);
    if (readable() && ticket === recoveryRevision) renderRecovery(saved, true);
  }
  function renderRecovery(items, refresh = false) {
    const rowRevision = ++recoveryRevision;
    recovery.replaceChildren(); statusChecks = new Map();
    const hasSuccessor = new Set(items.map(item => item.intent.retry_of).filter(Boolean));
    for (const item of items) {
      if (hasSuccessor.has(item.intent.request_id)) continue;
      const unstarted = item.started === false && item.state === 'pending', refused = item.state === 'refused_stale_lead';
      if (!['pending', 'admitted', 'delivered', 'failed_after_delivery', 'not_delivered', 'refused_stale_lead'].includes(item.state)) continue;
      const delivery = mountDeliveryRow(recovery, { id: item.intent.request_id, text: item.intent.input });
      const { row, button: action } = delivery;
      let looking = false;
      function setState(state) {
        delivery.update(state === 'failed_after_delivery' ? { heading: 'Failed after delivery', detail: 'No reply received' }
          : ['unstarted', 'not_delivered', 'refused_stale_lead'].includes(state) ? { heading: 'Not delivered', label: 'Retry' }
            : { heading: state === 'delivered' ? 'Sent' : 'Sending' });
      }
      setState(unstarted && !leaving.has(item.intent.request_id) ? 'unstarted' : item.state);
      // Resolves to the answer only when it settles what happened to the message.
      const checkStatus = async () => {
        if (!readable() || looking || unstarted) return null;
        looking = true;
        try {
          const result = await actions.reconcile(thread.id, item.intent.request_id);
          if (!readable() || rowRevision !== recoveryRevision) return null;
          const state = result.state.state, unresolved = result.response?.state === 'unknown' && !refused;
          if (!unresolved && state === 'answered') { statusChecks.delete(item.intent.request_id); row.remove(); onReply(item.intent.request_id); return result; }
          setState(unresolved ? 'pending' : state);
          if (unresolved || ['admitted', 'delivered'].includes(state)) statusChecks.set(item.intent.request_id, checkStatus);
          else statusChecks.delete(item.intent.request_id);
          return unresolved ? null : result;
        } catch (_) { return null; }
        finally { looking = false; }
      };
      const retryNow = async () => {
        if (!usable() || sending || leaving.has(item.intent.request_id)) return; action.disabled = true; sending = true; update();
        const generation = ++sendGeneration; let nextId = null, record = null, release = () => {};
        try {
          // The service is asked first, so a message that arrived after all never goes twice.
          const proof = await checkStatus();
          if (!unstarted && !['not_delivered', 'refused_stale_lead'].includes(proof?.state.state)) return;
          release = await acquirePreparation();
          const show = await getShow(thread.id); if (!usable()) throw new Error('Thread scope unavailable');
          const next = makeIntent(thread.id, item.intent.input, show, closedDecision(show, thread.id));
          const { stream_id, generation: led } = item.intent.expected_lead;
          const moved = refused || show.append_target?.stream_id !== stream_id || show.append_target.generation !== led;
          nextId = unstarted && !moved ? item.intent.request_id : next.request_id;
          if (moved) await actions.replace({ threadId: thread.id, originalRequestId: item.intent.request_id, intent: next, confirmed: true });
          if (moved && next.type === 'thread_ledger.thread.append.v2') record = next;
          const callbacks = { show, fresh: true, confirmed: true,
            onCommitted() {
              if (sendGeneration === generation) { sending = false; update(); } },
            onStarted() { void refreshRecovery().catch(() => {}); }, onHandoff() { release(); } };
          const result = record ? null : moved || unstarted
            ? await actions.sendUnstarted({ threadId: thread.id, requestId: nextId, input: item.intent.input, ...callbacks })
            : await actions.retry({ threadId: thread.id, originalRequestId: item.intent.request_id, newRequestId: nextId,
              statusRequestId: proof.statusRequestId, response: proof.response, ...callbacks });
          if (readable() && result?.state === 'answered') onReply(nextId);
        } catch (_) { record = null; /* The message keeps its own row. */ }
        finally {
          release();
          if (nextId && readable()) { try { await refreshRecovery(); } catch (_) {} }
          if (sendGeneration === generation) sending = false; if (readable()) { action.disabled = false; announce(); update(); }
        }
        if (record && readable()) { records.track(record.request_id); await retryRecord(record); }
      };
      action.addEventListener('click', () => void retryNow());
      if (!unstarted && ['pending', 'admitted', 'delivered'].includes(item.state)) {
        statusChecks.set(item.intent.request_id, checkStatus);
        if (refresh) void checkStatus();
      }
    }
    announce();
  }
  // The thread changed after the read behind this Send and nothing was saved.
  // Read it again and submit the same request once more.
  async function followConflict(result) {
    if (result?.state !== 'draft' || !result.conflict || !usable()) return result;
    const release = await acquirePreparation();
    try {
      const show = await getShow(thread.id);
      return await actions.retryRecord({ intent: result.intent, show, fresh: true, confirmed: true,
        onStarted: () => { void records.reload().catch(() => {}); }, onHandoff: release });
    } finally { release(); }
  }
  async function retryRecord(intent, refused = false) {
    if (!usable() || sending) return;
    sending = true; update();
    let release = () => {};
    try {
      release = await acquirePreparation();
      const show = await getShow(thread.id);
      if (!usable()) throw new Error('Thread unavailable');
      const result = await followConflict(await actions.retryRecord({ intent, refused, show, fresh: true, confirmed: true,
        onStarted: () => { void records.reload().catch(() => {}); }, onHandoff: () => release() }));
      if (readable() && result.state === 'answered') onReply(intent.request_id);
      else if (readable() && result.state === 'saved') onSaved();
    } catch (_) { /* The message keeps its Retry. */ }
    finally {
      release(); sending = false;
      if (readable()) { announce(); update(); await records.reload().catch(() => {}); }
    }
  }
  if (outbox.records && pendingEnabled) {
    // Allow status checks after a manual reassignment, never background replay.
    records = createThreadRecordRecovery({ threadId: thread.id, records: outbox.records, actions, leaving,
      getShow: leadChange ? undefined : getShow, confirmationReads, latestRead,
      readable, writable: () => recordEnabled && usable() && !sending, retry: retryRecord, onSends, onWorking, onReply });
    void records.refresh().catch(() => {});
  }
  host.append(composer.element);
  const update = () => { send.disabled = !usable() || sending || attemptedVersion === draftVersion || storageFailed || (!input.value.trim() && !composer.snapshot().attachmentCount);
    again.hidden = !storageFailed && !(failed && (usable() || reopen)); again.disabled = !readable(); };
  const saveCurrent = () => {
    if (!readable()) { storageFailed = true; announce(); update(); return; }
    const value = input.value, localVersion = draftVersion;
    pending = draftQueue.save(thread.id, value, undefined, composer.savedImages(),
      () => localVersion !== draftVersion && localVersion !== submittingVersion, pictures.missing());
    pending.then(() => {
      if (localVersion === draftVersion) { storageFailed = false; if (!disposed) {
        announce(); update();
      } } },
    () => { if (localVersion === draftVersion) { storageFailed = true; if (!disposed) { announce(); update(); } } });
    update();
  };
  // A box that has stored no words of its own never writes over those of another one.
  async function saveMissing() {
    if (!pending && (await draftQueue.load(thread.id, outbox).catch(() => ({ text: 'unread' }))).text) return;
    if (!sending) saveCurrent();
  }
  const changed = () => { draftVersion++; failed = waiting = false; saveCurrent(); };
  composer.setSavedImages(draft.attachments);
  pictures.leaveOut(draft.missing);
  renderRecovery(restored, true);
  // Words left under the agent before belong to the thread. They wait here for a Send.
  const left = leadChange?.();
  if (left?.text && readable()) { composer.setText([input.value, left.text].filter(Boolean).join('\n')); changed(); left.restored?.(); }
  async function settleDuplicate() {
    const revision = draftVersion, settled = claim.settled();
    waiting = true; announce();
    try {
      const version = await pending;
      await settled;
      if (!readable() || draftVersion !== revision) return;
      if (waiting) { waiting = false; announce(); }
      const saved = await outbox.readDraftSnapshot(thread.id);
      if (!readable() || draftVersion !== revision) return;
      if (saved.version > version && !saved.text && !saved.attachments?.length) {
        composer.setText(''); composer.setSavedImages(); draftVersion++; pending = null;
        onSaved(); void records?.reload().catch(() => {}); update();
      }
    } catch (_) { /* The original draft remains available for a later explicit send. */ }
  }
  async function submit(text, media, recordingId, consumeImages, claimed) {
    if (!usable() || sending || storageFailed || (!recordingId && attemptedVersion === draftVersion)
      || (!text.trim() && !media?.attachments)) return false;
    const releaseDraft = recordingId ? () => {} : claimed || claim.take();
    if (!releaseDraft) { await settleDuplicate(); return false; }
    sending = true; failed = waiting = false; announce(); update();
    if (recordingId && recordEnabled) voiceHandoff = { id: recordingId, complete: consumeImages };
    const version = draftVersion, generation = ++sendGeneration;
    submittingVersion = version;
    let intent, result, record = false, committed = false, release = () => {};
    const delivery = left => onDelivery({ id: intent.request_id, left, result, clear: composer.isClear(recordingId), closeBox: composer.dispose });
    const handoff = () => { release(); delivery(true); };
    try {
      if (!recordingId && !pending) {
        // This box has stored no words of its own. Another one may have, and they are not replaced.
        const stored = await draftQueue.load(thread.id, outbox);
        if (draftVersion === version && stored.text) {
          composer.setText(stored.text); draftVersion++;
          pending = stored.version ? Promise.resolve(stored.version) : null;
        }
        if (draftVersion !== version) throw new Error(DRAFT_CHANGED);
        saveCurrent();
      }
      const persistedVersion = await pending;
      if (!readable()) throw new Error('Thread scope unavailable');
      if (recordingId) {
        release = await acquirePreparation();
        if (!usable()) throw new Error('Thread scope unavailable');
        const show = await getShow(thread.id);
        if (!usable()) throw new Error('Thread scope unavailable');
        intent = makeIntent(thread.id, text, show, closedDecision(show, thread.id), media, recordingId);
        record = intent.type === 'thread_ledger.thread.append.v2';
        result = await actions.send({ intent, show, fresh: true, confirmed: true, onHandoff: handoff,
          onCommitted() { committed = true; if (record) records.track(intent.request_id); else consumeImages?.(); if (sendGeneration === generation) { sending = false; update(); } announce(); },
          onStarted() { void (record ? records.reload() : refreshRecovery()).catch(() => {}); } });
      } else {
        // The message is stored under its own number first. Only then the box is empty, and every try sends that number.
        await storedMessages();
        intent = makeIntent(thread.id, text, null, undefined, media);
        record = intent.type === 'thread_ledger.thread.append.v2';
        if (consumeImages?.(intent.request_id) === false) throw new Error(DRAFT_CHANGED);
        leaving.add(intent.request_id);
        intent = record ? await outbox.records.persist(intent, persistedVersion)
          : await outbox.persistConfirmedIntent(intent, { confirmed: true, requireNew: true, draftVersion: persistedVersion });
        committed = true; releaseDraft(); leaveBox(intent.request_id, text, version);
        if (sendGeneration === generation) { sending = false; update(); }
        announce();
        if (record) { records.track(intent.request_id); void records.reload().catch(() => {}); }
        else void refreshRecovery().catch(() => {});
        release = await acquirePreparation();
        if (!usable()) throw new Error('Thread scope unavailable');
        const show = await getShow(thread.id);
        if (!usable()) throw new Error('Thread scope unavailable');
        const started = () => { leaving.delete(intent.request_id); void (record ? records.reload() : refreshRecovery()).catch(() => {}); };
        result = await (record ? actions.retryRecord({ intent, show, fresh: true, confirmed: true, onStarted: started, onHandoff: handoff })
          : actions.sendUnstarted({ threadId: thread.id, requestId: intent.request_id, input: intent.input, show, fresh: true, confirmed: true, onStarted: started, onHandoff: handoff }));
      }
      if (record) result = await followConflict(result);
      if (result?.state === 'answered' && readable()) onReply(intent.request_id);
      else if (record && result?.state === 'saved' && readable()) onSaved();
    } catch (error) {
      if (error?.message === DRAFT_CHANGED) throw error;
      // The write can have succeeded although its answer was lost.
      const stored = !committed && !recordingId && (await storedMessages()).includes(intent?.request_id);
      if (stored) committed = true;
      if (readable() && (stored || error?.code === 'draft_claimed')) {
        leaveBox(intent.request_id, text, version);
        void records?.reload().catch(() => {});
        onSaved();
      } else if (readable() && !committed) {
        // A recording has its own Retry.
        failed = !recordingId; announce();
      }
      if (committed && !recordingId) result ??= { state: 'not_submitted' };
    }
    finally {
      release(); releaseDraft();
      if (intent) leaving.delete(intent.request_id);
      if (!committed && voiceHandoff?.id === recordingId) voiceHandoff = null;
      if (committed && readable()) {
        try {
          if (record) await records.reload();
          else await refreshRecovery();
        } catch (_) { /* The message keeps its own row. */ }
      }
      if (sendGeneration === generation) sending = false;
      if (!disposed) { announce(); update(); }
      if (committed) delivery(false);
    }
    return committed && intent.request_id;
  }
  // The words of a stored message leave the box. What was typed after them stays.
  function leaveBox(id, text, version) {
    pictures.left([id]); attemptedVersion = version;
    if (!readable()) return;
    const rest = draftVersion === version ? '' : input.value.startsWith(text) ? input.value.slice(text.length) : null;
    if (rest === null) return;
    if (draftVersion === version) composer.setSavedImages();
    composer.setText(rest); draftVersion++; pending = null;
    if (rest) saveCurrent();
  }
  function tryAgain() {
    if (storageFailed) { saveCurrent(); return; }
    if (usable()) send.click(); else reopen?.();
  }
  input.addEventListener('input', changed);
  again.addEventListener('click', tryAgain); update();
  return { async bring(text, attachments, items) {
    while (claim.held) await claim.settled();
    if (!usable()) return false;
    pictures.adopt(items);
    composer.setSavedImages([...composer.savedImages(), ...attachments.filter(image => !composer.savedImages().some(saved => saved.key === image.key))]);
    composer.setText([input.value, text].filter(Boolean).join('\n')); changed();
    await pending; return true;
  },
  // A message that was refused elsewhere gets its own row with Retry. A thread without a record takes no pictures.
  async keep(intent) {
    if (!readable() || (!recordEnabled && intent.attachments?.length)) return false;
    if (recordEnabled) {
      const { expected_lead, ...message } = intent;
      await outbox.records.keep(message);
      if (readable()) { records.track(message.request_id); await records.reload(); }
    } else {
      await outbox.persistConfirmedIntent(intent, { confirmed: true });
      if (readable()) await refreshRecovery();
    }
    return true;
  }, historyRendered(node, latestAccepted) {
    if (!voiceHandoff) return;
    const { id, complete } = voiceHandoff;
    const row = [...node.querySelectorAll('.slot-chat-row.is-user[data-thread-request-id]')].find(item => item.dataset.threadRequestId === id);
    const confirmedAfter = confirmationReads?.get(id);
    if (row || (confirmedAfter !== undefined && latestAccepted > confirmedAfter)) {
      voiceHandoff = null; complete?.();
    }
  }, setPlaceholder: composer.setPlaceholder, recording: composer.recording, cancelRecording: composer.cancelRecording, async dispose() { disposed = true; voiceHandoff = null;
    working.dispose();
    transcript?.removeEventListener('click', sendAction);
    input.removeEventListener('input', changed);
    again.removeEventListener('click', tryAgain);
    await composer.dispose(); ownVoice?.remove(); await pending?.catch(() => {});
    status.remove(); again.remove(); recovery.remove(); }, flush: () => pending,
  async refreshStatuses() {
    if (leadChange && readable()) {
      // A poll shares the action queue so it cannot supersede an explicit
      // Send read, or restore a grant after a newer refusal.
      let release;
      try {
        release = await acquirePreparation();
        if (readable()) await getShow(thread.id);
      } catch (_) {
        // The panel retired write authority. Keep the readable draft in place.
      } finally {
        release?.();
        if (readable()) update();
      }
    }
    if (!readable()) return;
    await records?.refresh().catch(() => {});
    for (const check of [...statusChecks.values()]) { if (!readable()) return; await check(); }
  } };
}
module.exports = { mountLedgerComposer };
