'use strict';

// Ledger delivery behind the Chat pane's own editor, with its authorized outbox and actions.
const { createThreadRecordRecovery } = require('./thread_record_recovery');
const { threadMedia, closedDecision } = require('../../pentacle-chat-core/src/services/threadRecord.ts');
const { mountDeliveryRow, mountDeliveryWorking } = require('./delivery_controls');
const { ALREADY_SENDING, DRAFT_CHANGED, NOT_SENT } = require('./draft_claim');
const { createDraftPictures } = require('./draft_records');

async function mountLedgerComposer(host, { compose, thread, outbox, draftQueue, actions, makeIntent, getShow, isCurrent, isCurrentRead = isCurrent,
  leadChange, transcriptHost,
  cc, mediaEnabled = false, recordEnabled = false, pendingEnabled = false, onSends = () => {}, onSaved = () => {}, onReply = () => {}, onDelivery = () => {}, acquirePreparation = async () => () => {}, env = host.ownerDocument.defaultView, pictures = createDraftPictures(env), recorderOptions, confirmationReads, latestRead }) {
  if (typeof compose !== 'function' || !thread?.id || !outbox || !draftQueue || !actions || typeof makeIntent !== 'function' || typeof getShow !== 'function'
      || typeof isCurrent !== 'function' || typeof isCurrentRead !== 'function' || typeof acquirePreparation !== 'function') throw new TypeError('Thread composer dependencies required');
  const draft = await draftQueue.load(thread.id, outbox);
  const restored = await actions.restore(thread.id);
  let resumedIntent = null;
  if (draft.resumeId) {
    const prior = (await outbox.records.list(thread.id)).find(item => item.intent.request_id === draft.resumeId);
    if (prior?.state !== 'draft' || prior.intent.input !== draft.text) throw new Error('Draft no longer available');
    resumedIntent = prior.intent;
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
    submitMedia: mediaEnabled ? submit : undefined, claimSubmission: claimPhoto, onClaimUnavailable: settleDuplicate, onImagesChanged: () => update(), onSavedImageRemoved: () => changed(), onMissingChanged: () => void saveMissing() });
  if (ownVoice) transcript?.append(ownVoice);
  const input = host.querySelector('[data-next-message]');
  const send = host.querySelector('[data-next-send]');
  const status = host.ownerDocument.createElement('span'); status.setAttribute('aria-live', 'polite');
  const recovery = host.ownerDocument.createElement('div'); recovery.setAttribute('aria-label', 'Pending thread inputs');
  recovery.className = 'thread-recovery';
  const saveAgain = host.ownerDocument.createElement('button'); saveAgain.type = 'button'; saveAgain.textContent = 'Save draft';
  status.className = 'next-working';
  host.append(status, saveAgain, recovery);
  const sendAction = async event => {
    const button = event.target.closest('.slot-chat-send-retry,.slot-chat-send-discard');
    if (!button || button.disabled || !records) return;
    button.disabled = true;
    try { await records.act(button.dataset.optimisticId, button.matches('.slot-chat-send-discard')); }
    catch {
      if (readable()) { intentError = ''; announce(); }
    } finally { button.disabled = false; }
  };
  transcript?.addEventListener('click', sendAction);
  const working = mountDeliveryWorking(host, env);
  const onWorking = id => working.update(id);
  const recordHost = host.ownerDocument.createElement('div'); recordHost.className = 'thread-recovery';
  let records;
  // The stored revision a Send takes. None is left once a message has taken it.
  let pending = draft.version ? Promise.resolve(draft.version) : null, disposed = false, sending = false, storageFailed = draft.failed === true;
  let draftVersion = 0, attemptedVersion = -1, sendGeneration = 0, intentError = '';
  const submitting = new Set();
  function claimPhoto(text) {
    if (claim.held) return null;
    if (pending && pictures.items.some(item => !item.saved)) {
      pictures.trySend();
      saveCurrent();
    }
    return claim.reserve(text, pending, host).release;
  }
  let voiceHandoff;
  let statusChecks = new Map(), recoveryRevision = 0, onTheirWay = 0;
  function announce() {
    if (storageFailed) status.textContent = 'Draft could not be saved.';
    else if (intentError) status.textContent = intentError;
    else status.textContent = sending ? 'Sending' : '';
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
      const unstarted = item.started === false && item.state === 'pending';
      if (!['pending', 'admitted', 'delivered', 'failed_after_delivery', 'not_delivered', 'refused_stale_lead'].includes(item.state)) continue;
      const delivery = mountDeliveryRow(recovery, { id: item.intent.request_id, text: item.intent.input });
      const { row, button: action } = delivery;
      let mode = unstarted ? 'resume' : 'check', proof = null;
      function setState(state, unresolved = false) {
        const labels = {
          unstarted: ['Not delivered', ''], resumed: ['Not delivered', ''],
          pending: ['Sending', ''], admitted: ['Sending', ''],
          delivered: ['Sent', ''], not_delivered: ['Not delivered', ''],
          refused_stale_lead: ['Not delivered', ''], failed_after_delivery: ['Failed after delivery', 'No reply received'],
          answered: ['Sent', ''],
        };
        const pair = labels[unresolved ? 'pending' : state] || labels.pending;
        mode = state === 'unstarted' ? 'resume' : state === 'not_delivered' && !unresolved && proof && !hasSuccessor.has(item.intent.request_id)
          ? 'retry' : ['refused_stale_lead', 'failed_after_delivery', 'answered', 'resumed'].includes(state) ? '' : 'check';
        delivery.update({ heading: pair[0], detail: pair[1], label: mode ? mode === 'resume' ? 'Resume' : mode === 'retry' ? 'Retry' : 'Check status' : '' });
      }
      setState(unstarted ? 'unstarted' : item.state);
      const checkStatus = async () => {
        if (!readable() || action.disabled || unstarted) return; action.disabled = true; proof = null;
        try {
          const result = await actions.reconcile(thread.id, item.intent.request_id);
          if (!readable() || rowRevision !== recoveryRevision) return;
          proof = result; const state = result.state.state, unresolved = result.response?.state === 'unknown';
          setState(state, unresolved);
          if (!unresolved && ['answered', 'not_delivered', 'failed_after_delivery'].includes(state)) statusChecks.delete(item.intent.request_id);
          if (!unresolved && state === 'answered') { row.remove(); onReply(item.intent.request_id); }
        } catch (_) { if (readable() && rowRevision === recoveryRevision) setState('pending', true); }
        finally { if (readable()) action.disabled = false; }
      };
      const retryNow = async () => {
        if (!usable() || !proof || sending) return; action.disabled = true; sending = true; update();
        const generation = ++sendGeneration; let nextId = null, release = () => {};
        try {
          release = await acquirePreparation();
          const show = await getShow(thread.id); if (!usable()) throw new Error('Thread scope unavailable');
          const next = makeIntent(thread.id, item.intent.input, show); nextId = next.request_id;
          const result = await actions.retry({ threadId: thread.id, originalRequestId: item.intent.request_id, newRequestId: nextId,
            statusRequestId: proof.statusRequestId, response: proof.response, show, fresh: true, confirmed: true,
            onCommitted() {
              if (sendGeneration === generation) { sending = false; update(); } },
            onStarted() { void refreshRecovery().catch(() => {}); }, onHandoff() { release(); } });
          if (readable() && result.state === 'answered') onReply(nextId);
        } catch (_) { /* The message keeps its own row. */ }
        finally {
          release();
          if (nextId && readable()) { try { await refreshRecovery(); } catch (_) {} }
          if (sendGeneration === generation) sending = false; if (readable()) { action.disabled = false; announce(); update(); }
        }
      };
      action.addEventListener('click', () => {
        if (mode === 'check') { void checkStatus(); return; }
        if (mode === 'retry') { void retryNow(); return; }
        if (mode !== 'resume' || !readable()) return;
        if (input.value) { intentError = ''; announce(); return; }
        resumedIntent = item.intent; composer.setText(item.intent.input); draftVersion++; attemptedVersion = -1;
        intentError = ''; setState('resumed'); update();
      });
      if (!unstarted && ['pending', 'admitted', 'delivered'].includes(item.state)) statusChecks.set(item.intent.request_id, checkStatus);
      if (refresh && !unstarted && mode === 'check') void checkStatus();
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
  async function retryRecord(intent) {
    if (!usable() || sending) return;
    sending = true; onTheirWay++; intentError = ''; update();
    let release = () => {};
    try {
      release = await acquirePreparation();
      const show = await getShow(thread.id);
      if (!usable()) throw new Error('Thread unavailable');
      const result = await followConflict(await actions.retryRecord({ intent, show, fresh: true, confirmed: true,
        onStarted: () => { void records.reload().catch(() => {}); }, onHandoff: () => release() }));
      if (readable() && result.state === 'answered') onReply(intent.request_id);
      else if (readable() && result.state === 'saved') onSaved();
    } catch (_) {
      if (readable()) { intentError = ''; announce(); }
    }
    finally {
      release(); sending = false; onTheirWay--;
      if (readable()) { announce(); update(); await records.reload().catch(() => {}); }
    }
  }
  if (outbox.records && pendingEnabled) {
    recordHost.setAttribute('aria-live', 'polite');
    host.append(recordHost);
    // Allow status checks after a manual reassignment, never background replay.
    records = createThreadRecordRecovery({ host: recordHost, threadId: thread.id, records: outbox.records, actions,
      getShow: leadChange ? undefined : getShow, confirmationReads, latestRead,
      readable, writable: () => recordEnabled && usable() && !sending, retry: retryRecord, onSends, onWorking, onReply,
      resume: intent => {
        if (!usable() || sending || input.value || composer.snapshot().attachmentCount) return;
        composer.setText(intent.input); composer.setSavedImages(intent.attachments);
        resumedIntent = intent; draftVersion++; intentError = ''; saveCurrent();
      } });
    void records.refresh().catch(() => {});
  }
  let notice, restore, restoring = false;
  const transition = leadChange?.();
  if (transition) {
    notice = host.ownerDocument.createElement('div'); notice.className = 'thread-recovery';
    const row = host.ownerDocument.createElement('div'); row.className = 'thread-recovery-card';
    row.textContent = transition.name + ' is now leading this thread.';
    notice.append(row); host.append(notice);
    if (transition.text) {
      restore = host.ownerDocument.createElement('button'); restore.type = 'button';
      restore.textContent = 'Restore draft'; row.append(restore);
      restore.onclick = async () => {
        if (restoring || restore.disabled || !usable() || sending || input.value) return;
        const version = draftVersion;
        restoring = true; restore.disabled = true;
        let release;
        try {
          release = await acquirePreparation();
          await getShow(thread.id);
          if (!usable() || sending || input.value || composer.snapshot().attachmentCount || version !== draftVersion
            || leadChange()?.text !== transition.text) return;
          composer.setText(transition.text); changed(); transition.restored?.(); restore.remove(); input.focus();
        } catch (_) {
          if (readable()) { intentError = ''; announce(); }
        } finally { restoring = false; release?.(); if (readable()) update(); }
      };
    }
  }
  host.append(composer.element);
  renderRecovery(restored, true);
  const update = () => { send.disabled = !usable() || (sending && !!composer.snapshot().attachmentCount) || attemptedVersion === draftVersion || (!input.value.trim() && !composer.snapshot().attachmentCount && !resumedIntent?.attachments);
    if (notice && !usable()) notice.remove();
    else if (notice && !notice.parentNode) host.insertBefore(notice, composer.element);
    if (restore) restore.disabled = restoring || !usable() || sending || !!input.value || !!composer.snapshot().attachmentCount;
    saveAgain.hidden = !storageFailed; saveAgain.disabled = !readable(); };
  const saveCurrent = () => {
    if (!readable()) { storageFailed = true; announce(); update(); return; }
    const value = input.value, localVersion = draftVersion;
    const id = resumedIntent?.type === 'thread_ledger.thread.append.v2' ? resumedIntent.request_id : undefined;
    pending = draftQueue.save(thread.id, value, id, composer.savedImages(),
      () => localVersion !== draftVersion && !submitting.has(localVersion), pictures.missing(), claim.pending(host));
    pending.then(() => {
      if (localVersion === draftVersion) { storageFailed = false; if (!disposed) {
        announce(); update();
      } } },
    () => { if (localVersion === draftVersion) { storageFailed = true; if (!disposed) { announce(); update(); } } });
    update();
  };
  // A box that has stored no words of its own never writes over those of another one.
  async function saveMissing() {
    if (claim.held && pending) return;
    if (!pending && (await draftQueue.load(thread.id, outbox).catch(() => ({ text: 'unread' }))).text) return;
    if (!sending) saveCurrent();
  }
  const changed = () => { resumedIntent = null; draftVersion++; intentError = ''; saveCurrent(); };
  composer.setSavedImages(draft.attachments ?? resumedIntent?.attachments);
  pictures.leaveOut(draft.missing);
  async function settleDuplicate() {
    const revision = draftVersion, settled = claim.settled();
    intentError = ALREADY_SENDING; announce();
    try {
      const version = await pending;
      await settled;
      if (!readable() || draftVersion !== revision) return;
      if (intentError === ALREADY_SENDING) { intentError = ''; announce(); }
      const saved = await outbox.readDraftSnapshot(thread.id);
      if (!readable() || draftVersion !== revision) return;
      if (saved.version > version && !saved.text && !saved.attachments?.length) {
        composer.setText(''); composer.setSavedImages(); draftVersion++; pending = null; resumedIntent = null;
        onSaved(); void records?.reload().catch(() => {}); update();
      }
    } catch (_) { /* The original draft remains available for a later explicit send. */ }
  }
  async function submit(text, media, recordingId, consumeImages, claimed) {
    const plain = !media && !recordingId && !resumedIntent;
    if (!usable() || (sending && !plain) || (!recordingId && attemptedVersion === draftVersion)
      || (!text.trim() && !media?.attachments && !resumedIntent?.attachments)) return false;
    if (plain && (!pending || storageFailed)) saveCurrent();
    const turn = plain && (!claim.held || sending) && claim.reserve(text, pending, host);
    const releaseDraft = recordingId ? () => {} : claimed || turn?.release || claim.take();
    if (!releaseDraft) { await settleDuplicate(); return false; }
    sending = true; onTheirWay++; intentError = ''; announce(); update();
    if (recordingId && recordEnabled) voiceHandoff = { id: recordingId, complete: consumeImages };
    const version = draftVersion, generation = ++sendGeneration;
    submitting.add(version);
    if (plain) {
      composer.setText('');
      update();
    }
    const same = !media || JSON.stringify(threadMedia(media)) === JSON.stringify(threadMedia({ attachments: resumedIntent?.attachments }));
    const prior = resumedIntent?.input === text && !recordingId && same ? resumedIntent : null;
    let intent, result, persistedVersion, record = false, committed = false, release = () => {};
    function complete(accepted) {
      const returned = releaseDraft(accepted);
      if (plain && returned && readable()) {
        composer.setText([returned, input.value].filter(Boolean).join('\n'));
        changed();
      }
    }
    const delivery = left => onDelivery({ id: intent.request_id, left, result, clear: composer.isClear(recordingId), closeBox: composer.dispose });
    try {
      if (!recordingId && !prior && !pending) {
        // This box has stored no words of its own. Another one may have, and they are not replaced.
        const stored = await draftQueue.load(thread.id, outbox);
        if (draftVersion === version && stored.text) {
          composer.setText(stored.text); draftVersion++;
          pending = stored.version ? Promise.resolve(stored.version) : null;
        }
        if (draftVersion !== version) throw new Error(DRAFT_CHANGED);
        saveCurrent();
      }
      const submitted = pending;
      if (turn?.ahead) await turn.ahead;
      persistedVersion = await submitted;
      if (!usable()) throw new Error('Thread scope unavailable');
      release = await acquirePreparation();
      if (!usable()) throw new Error('Thread scope unavailable');
      const show = await getShow(thread.id);
      if (!usable()) throw new Error('Thread scope unavailable');
      const recordDraft = prior?.type === 'thread_ledger.thread.append.v2';
      if (recordDraft && !recordEnabled) throw new Error('Thread unavailable');
      const resumed = prior && !recordDraft ? prior : null;
      intent = resumed || makeIntent(thread.id, text, show, closedDecision(show, thread.id, recordDraft ? prior.closed_decision : undefined), media || (recordDraft ? threadMedia(prior) : undefined), recordingId);
      if (recordDraft) intent = { ...intent, request_id: prior.request_id };
      record = intent.type === 'thread_ledger.thread.append.v2';
      if (!recordingId) await storedMessages();
      if (!recordingId && consumeImages?.(intent.request_id) === false) throw new Error(DRAFT_CHANGED);
      const callbacks = {
        onCommitted() {
          committed = true;
          if (!recordingId) pictures.left([intent.request_id]);
          else if (!record) consumeImages?.();
          if (!recordingId) { attemptedVersion = version; resumedIntent = null; }
          if (record) records.track(intent.request_id);
          if (!recordingId && readable() && draftVersion === version) { composer.setText(''); draftVersion++; pending = null; }
          complete(true);
          if (sendGeneration === generation) { sending = false; update(); }
          announce();
          if (!record) void refreshRecovery().catch(() => {});
        },
        onStarted() { void (record ? records.reload() : refreshRecovery()).catch(() => {}); },
        onHandoff() { release(); delivery(true); },
      };
      result = resumed
        ? await actions.sendUnstarted({ threadId: thread.id, requestId: resumed.request_id, input: text, show, fresh: true,
          confirmed: true, ...callbacks })
        : await actions.send({ intent, show, fresh: true, draftVersion: recordingId ? undefined : persistedVersion, confirmed: true, ...callbacks });
      if (record) result = await followConflict(result);
      if (result?.state === 'answered' && readable()) onReply(intent.request_id);
      else if (record && result?.state === 'saved' && readable()) onSaved();
    } catch (error) {
      if (!plain && error?.message === DRAFT_CHANGED) throw error;
      // The account check after a transaction can fail even though the
      // outbox has already taken this exact revision.
      const stored = !committed && !recordingId && intent && ((await storedMessages()).includes(intent.request_id)
        || (persistedVersion && await outbox.draftOwner(thread.id, persistedVersion).catch(() => null) === intent.request_id));
      if (stored) committed = true;
      if (readable() && (stored || error?.code === 'draft_claimed')) {
        if (draftVersion === version) {
          composer.setSavedImages(); composer.setText(''); draftVersion++; pending = null; resumedIntent = null;
        }
        complete(true);
        void records?.reload().catch(() => {});
        onSaved();
      } else if (readable() && !committed) {
        complete(false);
        intentError = NOT_SENT;
        announce();
      }
    }
    finally {
      submitting.delete(version); release(); releaseDraft(); onTheirWay--;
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
  input.addEventListener('input', changed);
  saveAgain.addEventListener('click', saveCurrent); update();
  // Refusals can arrive in either order, even after the box opens. Only rearrange the
  // untouched words we put at the front. An edit belongs to the writer.
  let returned = [];
  const words = rows => rows.map(row => row.text).join('\n');
  return { async bring(text, attachments, items, order) {
    while (claim.held) await claim.settled();
    if (!usable()) return false;
    pictures.adopt(items);
    composer.setSavedImages([...composer.savedImages(), ...attachments.filter(image => !composer.savedImages().some(saved => saved.key === image.key))]);
    let draft = input.value;
    if (text && order !== undefined) {
      const prefix = words(returned);
      if (prefix && (draft === prefix || draft.startsWith(prefix + '\n'))) draft = draft.slice(prefix.length);
      else returned = [];
      returned.push({ text, order });
      returned.sort((a, b) => a.order - b.order);
      draft = returned.length === 1 ? [text, draft].filter(Boolean).join('\n') : words(returned) + draft;
    } else {
      returned = [];
      draft = [text, draft].filter(Boolean).join('\n');
    }
    composer.setText(draft); changed();
    await pending; return true;
  }, historyRendered(node, latestAccepted) {
    if (!voiceHandoff) return;
    const { id, complete } = voiceHandoff;
    const row = [...node.querySelectorAll('.slot-chat-row.is-user[data-thread-request-id]')].find(item => item.dataset.threadRequestId === id);
    const confirmedAfter = confirmationReads?.get(id);
    if (row || (confirmedAfter !== undefined && latestAccepted > confirmedAfter)) {
      voiceHandoff = null; complete?.();
    }
  }, setPlaceholder: composer.setPlaceholder, recording: composer.recording, cancelRecording: composer.cancelRecording,
  leaving: () => composer.leaving() || onTheirWay > 0, async dispose() { disposed = true; voiceHandoff = null;
    working.dispose();
    transcript?.removeEventListener('click', sendAction);
    input.removeEventListener('input', changed);
    saveAgain.removeEventListener('click', saveCurrent);
    await composer.dispose(); ownVoice?.remove(); await pending?.catch(() => {});
    notice?.remove(); status.remove(); saveAgain.remove(); recovery.remove(); recordHost.remove(); }, flush: () => pending,
  async refreshStatuses() {
    if (leadChange && readable()) {
      // A poll shares the action queue so it cannot supersede an explicit
      // Restore or Send read, or restore a grant after a newer refusal.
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
