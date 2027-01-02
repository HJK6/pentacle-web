'use strict';
const { modelAndEffort } = require('./chat_status');
const { threadRecordAppend } = require('../../pentacle-chat-core/src/services/threadRecord.ts');
const { decodeThreadShow } = require('../../pentacle-chat-core/src/services/threadTimeline.ts');
const { createImageAttachments } = require('./image_attachments');
const { acceptedDesigns, reviewDesign, retainedScreens } = require('./thread_design');
const { ledgerSourceId } = require('./thread_sources');
const { validTime } = require('./thread_timeline_key');
const { createThreadSummarySession } = require('./thread_summary_session');
const { decodeThreadSource, sourceKey } = require('../../pentacle-chat-core/src/services/threadSummary.ts');
const { readRolling, createReviewActions } = require('./thread_review');
const { mountThreads } = require('./threads');
const { createThreadManage, canArchive, shownLead } = require('./thread_manage');
const { createThreadReplace, leadsByThread, rerouted } = require('./thread_replace');
const { createFixtureReadAdapter, linkedEntry, readDenied, scopeLost, retryPause } = require('./thread_read_session');
const { threadMarks } = require('../../pentacle-chat-core/src/services/threadMarks.ts');
const { openThreadIndexedStore, THREAD_STORE } = require('./thread_indexed_store');
const { createThreadOutbox } = require('./thread_outbox');
const { createThreadActions } = require('./thread_actions');
const { hydrateDesignPreviews } = require('./design_links');
const { promiseMarkers } = require('./promise_markers');
const { createThreadDraftQueue } = require('./thread_draft_queue');
const { pagePictures, threadDraftKey, createReturnedText } = require('./draft_records');
const { isDocument } = require('./composer_documents');
const { ledgerPosition } = require('./thread_switch_anchor');
const { createThreadChat } = require('./thread_chat');
const { createUnusedChats } = require('./unused_chats');
const { threadOpeningView } = require('./thread_opening');
const { replyRoute } = require('./assistant_thread_labels');
const { renderLedgerDelivery } = require('./chat');
const { emptyComposerPicture } = require('./composer');

const bindingPair = value => [value?.stream_id, value?.generation];
const filingBindingKey = show => show && JSON.stringify([show.state, bindingPair(show.lead), bindingPair(show.chat),
  bindingPair(show.append_target ?? show.lead), show.lead_qualifies]);

// Only the contextual show can supply text. No timeline or read-state inference.
function quietRecap(show) {
  const recap = show.rolling.recap;
  const text = value => typeof value === 'string' && !!value.trim();
  if (show.state !== 'open' || show.waiting || show.waiting_for_operator?.length || show.held?.length
    || show.rolling.hold || show.rolling.proposal || show.rolling.question_ids.length
    || !text(recap?.revision) || !text(recap.summary) || typeof recap.owner !== 'string' || typeof recap.next !== 'string'
    || !Array.isArray(recap.sources) || !recap.sources.length || !recap.sources.every(source =>
      text(source?.subject_kind) && text(source.subject_stream) && text(source.subject_id) && validTime(source.happened_at))) return;
  // The service orders recap sources from oldest to newest.
  return { revision: recap.revision, summary: recap.summary, owner: recap.owner, next: recap.next,
    sourceTime: recap.sources.at(-1).happened_at };
}

// A thread that opens with nothing to show waits this long after its messages for the rest, then shows what it has.
const OPENING_WAIT_MS = 600;
// All IO is scoped to the authenticated host. Losing scope tears down the panel.
const isFinishedThread = show => show?.state === 'finished' && show.merged_into === null;
function questionIds(show) {
  if (show?.state === 'finished') return readRolling(show)?.questionIds || [];
  return Array.isArray(show?.waiting_for_operator) ? show.waiting_for_operator : [];
}
function questionRevision(question) { return question?.envelope?.card?.design?.revision_id ?? null; }
function exactThreadQuestion(reply, requestId, threadId, candidate) {
  const question = reply?.question;
  return reply?.type === 'prompt.status.ok' && reply.request_id === requestId
    && question?.question_id === candidate.question_id && question.current_thread_id === threadId
    && question.state === 'open' && typeof candidate.notification_id === 'string' && !!candidate.notification_id
    && question.notification_id === candidate.notification_id && questionRevision(question) === questionRevision(candidate)
    ? question : null;
}

async function mountThreadPanel(host, { cc, boundary, questionController, resolvedQuestions, reviewAttempts = new Map(), archives, threadDrafts, replaceView, env = host.ownerDocument.defaultView,
  leadChange = () => ({ name: 'A new agent' }),
  icons, initialThreadId, switchFrom, onFullScreen, onNavigate, onBinding, onFiling, onRevoke, nativeLeaving, onSummary, onQuestion, jumpNativeSource, onSwitch, attachTranscriptScroll, onClose = () => {}, onScopeLost = () => {}, openStore = openThreadIndexedStore, filingsFor, browseStateFor,
  getInventory = () => ({}), subscribeInventory = () => () => {}, recorderOptions, addressedRoute, addressedVoice, addressedScope, addressedConversation, onDelivery, onDeliveryStates = () => {}, cacheFor, ownsCache, readList, markLinks = () => {} } = {}) {
  if (!cc || !boundary || !(await boundary.open())) throw new Error('Threads unavailable');
  const initial = boundary.current(), namespace = initial.scope;
  const scope = { namespace, connectionGeneration: initial.connectionGeneration };
  if (!namespace || (addressedScope && (namespace !== addressedScope.namespace
    || initial.connectionGeneration !== addressedScope.connectionGeneration))) throw new Error('Threads unavailable');
  const store = await openStore({ indexedDB: env.indexedDB, name: THREAD_STORE });
  if (boundary.current().scope !== namespace || boundary.current().connectionGeneration !== initial.connectionGeneration) {
    store.close(); throw new Error('Threads unavailable');
  }
  let disposed = false, view, session, lastShow = null, selectedReady = Promise.resolve(), activeComposer = null, addressedDelivery = null;
  let factsShowEpoch = 0, factsAcceptedShow = null, ended = false;
  let filingShowEpoch = 0, filingBindingTicket = 0, filingBinding = null;
  let sends = new Map();
  let questionRows = [], questionShow = null, questionEpoch = 0, questionReadKey = null, catalog = null, catalogEpoch = 0, hiddenDesigns = new Set();
  let actionEpoch = 0, summaryGeneration = 0, questionPending = null;
  let summaryBinding = null, reviewNotice = null;
  let recapBinding = null, recapShow = null;
  // What a first opening still waits for, and the reads that started with it.
  let filling = null, questionsRead = false, early = null;
  const selectedAuthorized = id => {
    const selected = boundary.current();
    const connection = cc.webConnectionState?.();
    const show = lastShow;
    return !disposed && selected.threadId === id && selected.scope === namespace
      && selected.connectionGeneration === initial.connectionGeneration
      && (!connection || (connection.open && String(connection.epoch) === initial.connectionGeneration))
      && show?.type === 'thread_ledger.thread.show.ok' && show.thread_id === id && show.canonical_thread_id === id && show.merged_into === null && show.state !== 'unregistered';
  };
  const summarySession = createThreadSummarySession({
    request: async payload => {
      try {
        const first = early?.summary?.requestId === payload.request_id && await early.summary.reply;
        const reply = first || await cc.threadSummary(namespace, payload.thread_id, payload.request_id, payload.before ?? null, payload.decisions === true);
        assertConnection(); return reply;
      } catch (error) { await checkScope(); throw error; }
    }, isCurrent: selectedAuthorized,
    nextId() {
      if (!early?.summary || early.summary.used) return env.crypto.randomUUID();
      early.summary.used = true; return early.summary.requestId;
    },
    onChange: () => publishSummary(),
  });
  function clearSummary(id = null, kept = null) {
    recapBinding = recapShow = null; questionsRead = false;
    questionRows = []; questionShow = null; questionReadKey = null; questionEpoch++; questionPending = null; summaryBinding = null;
    catalog = null; catalogEpoch++; hiddenDesigns.clear(); actionEpoch++; summaryGeneration++;
    summarySession.clear(id, kept);
  }
  // The first reads go out together with the thread's details. Each one is authorized by itself.
  function readEarly(id) {
    const requestId = env.crypto.randomUUID(), quiet = read => Promise.resolve().then(read).catch(() => null);
    early = { id, summary: typeof cc.threadSummary === 'function' && { requestId, used: false, reply: quiet(() => cc.threadSummary(namespace, id, requestId, null, false)) },
      prompts: typeof cc.promptList === 'function' && quiet(() => cc.promptList({ open: true })) };
  }
  function endFilling() {
    if (filling?.timer != null) env.clearTimeout(filling.timer);
    filling = null;
  }
  // Lines, linked messages and questions come in between and below the messages, so a first opening shows them together.
  function isFilling(state) {
    if (!filling) return false;
    // The details can say that no agent leads the thread now. Then there is no chat to wait for.
    const shown = summarySession.snapshot(), base = native ? !!returnChat || freshShow : state.started;
    if (filling.id !== state.selected || state.denied || state.historyHidden || state.error || state.stale || pendingAnchor || sends.size || change
      || filling.late || (base && state.started && (native || filling.composed) && (shown.eventsLoaded || shown.error)
        && (questionsRead || !questionIds(questionShow).length))) { endFilling(); return false; }
    if (base && filling.timer == null) {
      const waiting = filling;
      filling.timer = env.setTimeout(() => { waiting.late = true; if (filling === waiting && session && !disposed) refresh(session.snapshot()); }, OPENING_WAIT_MS);
    }
    return true;
  }
  // What the thread shows now, for the next time it opens. It is kept with its saved page and goes with it.
  function keepOpening(state) {
    if (filling || !freshShow || addressedRoute || change || state.denied || state.historyHidden || (native && !returnChat)
      || !state.selected || !selectedAuthorized(state.selected) || !summarySession.snapshot().eventsLoaded) return;
    session.keepOpening(state.selected, { show: lastShow, chat: native ? returnChat : null, recap: recapShow === questionShow && !!recapShow,
      summary: summarySession.keep(), questionRows, catalog, composer: session.opening(state.selected)?.composer });
  }
  // The thread stands as it was left, and every read starts at once. Nothing can be sent before the fresh details
  // confirm who leads it: a message reads them again, and the thread's own box waits for them.
  function restoreOpening(id, kept) {
    lastShow = questionShow = kept.show; routeShow = decodeThreadShow(kept.show, id);
    filingBinding = filingBindingKey(routeShow);
    if (kept.recap) { recapBinding = filingBinding; recapShow = kept.show; }
    questionRows = kept.questionRows; catalog = kept.catalog; questionsRead = true;
  }
  function restoreChat(id, kept) {
    chatDraft = threadDrafts?.resume?.(namespace, id, draftSaver(id)) || null;
    if (!chatDraft) return;
    native = selectionLocked = true; returnChat = kept.chat;
    onBinding?.(id, kept.chat, kept.show.promise_receipts);
  }
  function summaryModel(state) {
    const overview = state.list.find(row => row.id === state.selected);
    const ids = (!overview || (overview.canonicalThreadId === state.selected && overview.mergedInto === null))
      && questionShow?.thread_id === state.selected && questionShow.canonical_thread_id === state.selected && questionShow.merged_into === null
      ? questionIds(questionShow) : [];
    const facts = !state.denied && selectedAuthorized(state.selected) && readRolling(questionShow);
    const origin = view?.pendingOrigin?.();
    const notice = reviewNotice?.id === state.selected ? reviewNotice?.message : null;
    const recap = facts && !state.historyHidden && !state.error && !overview?.waiting
      && recapShow?.thread_id === state.selected && recapShow === questionShow && quietRecap(recapShow);
    const review = facts?.hold || facts?.proposal || notice || origin
      ? { hold: facts?.hold, proposal: facts?.proposal, ...origin, notice, sendReview: summaryActions.sendReview }
      : recap ? { recap } : undefined;
    const designs = acceptedDesigns(state.history, catalog).filter(candidate => !hiddenDesigns.has(JSON.stringify([candidate.questionId, candidate.revisionId])));
    const mark = overview?.mark ?? (state.selected && selectedAuthorized(state.selected) ? threadMarks([state.selected]).get(state.selected) : undefined);
    const held = isFilling(state);
    const exchanges = native && lastShow?.chat && (state.latestAccepted || state.provisional) && !state.denied && !state.error
      ? state.history.filter(row => linkedEntry(row, lastShow) && row.fullText && !row.sourceMissing
        && (row.kind === 'input' || row.kind === 'reply')) : [];
    // Rebuild from this selection on every refresh. Status needs only the exact keys of previews.
    const compactSources = new Set(state.history.filter(row => row.preview)
      .map(row => JSON.stringify([row.happenedAt, row.subjectId, row.subjectKind, row.subjectStream])));
    // The bound Chat opens its own messages from the native transcript, whatever the ledger holds.
    const chatStream = native && lastShow?.chat ? lastShow.chat.stream_id : null;
    return { generation: summaryGeneration, opening: held, manage: manageModel(state), replace: replaceModel(state), review: held ? undefined : review, designs, mark, hue: state.context?.hue ?? overview?.hue, summary: summarySession.snapshot(), eventHistory: state.history.filter(row => row.kind === 'event'),
      hasOlder: state.hasOlder, retryHistory: state.retryHistory,
      isCompactSource: source => compactSources.has(JSON.stringify(sourceKey(source))),
      isChatSource: source => chatStream !== null && source.subject_stream === chatStream,
      ...(native && { exchanges, homeStream: lastShow?.stream_id }),
      timelineStarted: state.started, timelineComplete: state.timelineComplete, timelineLoading: state.loading, timelineError: !!state.error || (state.stale && !state.started),
      waiting: overview?.waiting === true || ids.length > 0,
      questions: held ? [] : questionRows.filter(row => (!state.historyHidden || row.origin_thread_id === state.selected)
        && ids.includes(row.question_id) && questionRows.filter(q => q.question_id === row.question_id).length === 1)
        .map(row => ({ id: row.question_id, title: row.envelope?.title || row.title, notificationId: row.notification_id, revisionId: questionRevision(row), threadState: questionShow.state })),
      title: shownTitle(state), lane: state.context?.lane, threadState: state.context?.threadState };
  }
  // A new name shows at once and gives way to the thread's own title when the daemon has answered.
  function shownTitle(state) { return state.context && manage.state(state.selected)?.title || state.context?.title; }
  function replaceModel(state) {
    return !state.denied && state.context && selectedAuthorized(state.selected) ? replace.view(state.selected) : undefined;
  }
  function manageModel(state) {
    const id = state.selected;
    if (state.denied || !state.context || !selectedAuthorized(id)) return undefined;
    const { busy, notice } = manage.state(id) || {}, lead = shownLead(lastShow);
    return { subject: 'thread', name: state.context.title || '', question: 'Archive this thread? Its history is kept.', pending: !!busy, notice,
      canDelete: canArchive(lastShow), rename: title => manage.rename(id, title), remove: () => manage.archive(id, lead),
      dismiss: () => manage.dismiss(id) };
  }
  function publishSummary() {
    if (!session || !view || disposed) return;
    const state = session.snapshot();
    // The last part of a first opening brings the messages with it.
    if (filling && !isFilling(state)) { refresh(state); return; }
    const model = summaryModel(state);
    keepOpening(state);
    view.updateSummary?.(model);
    if (state.selected && selectedAuthorized(state.selected)) onSummary?.(state.selected, model, summaryActions);
    else if (state.selected) onSummary?.(state.selected, {}, summaryActions);
  }
  async function refreshCatalog() {
    const id = boundary.current().threadId, ticket = ++catalogEpoch;
    if (!selectedAuthorized(id) || typeof env.fetch !== 'function') return;
    try {
      const response = await env.fetch('/api/designs', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
      const value = response.ok ? await response.json() : null; await checkScope();
      if (ticket === catalogEpoch && selectedAuthorized(id)) { catalog = value; publishSummary(); }
    } catch (_) { if (ticket === catalogEpoch) { catalog = null; publishSummary(); } }
  }
  function questionMembership(show) {
    return JSON.stringify([show?.state, [...questionIds(show)].sort()]);
  }
  function refreshQuestions(refreshShow = false) {
    if (typeof cc.promptList !== 'function') return Promise.resolve();
    if (questionPending) return questionPending;
    questionReadKey = questionMembership(questionShow);
    const pending = readQuestions(refreshShow).finally(() => {
      if (questionPending !== pending) return;
      questionPending = null;
      if (selectedAuthorized(boundary.current().threadId) && questionReadKey !== questionMembership(questionShow)) void refreshQuestions();
    });
    questionPending = pending; return pending;
  }
  async function readQuestions(refreshShow) {
    const id = boundary.current().threadId, ticket = ++questionEpoch;
    if (!selectedAuthorized(id)) return;
    try {
      const first = early?.id === id && early.prompts;
      if (early) early.prompts = null;
      const [shown, listed] = await Promise.all([refreshShow ? session.readShow(id, true) : questionShow || lastShow, first || cc.promptList({ open: true })]);
      // A question newer than the early list needs the list of now.
      const reply = first && questionIds(shown).some(qid => !listed?.questions?.some(q => q?.question_id === qid)) ? await cc.promptList({ open: true }) : listed;
      // The questions are read while the account is checked, and count only once it is confirmed.
      const scoped = checkScope(); scoped.catch(() => {});
      if (ticket !== questionEpoch || !selectedAuthorized(id)) return;
      questionReadKey = questionMembership(shown);
      const candidates = reply?.type === 'prompt.list.ok' && Array.isArray(reply.questions) ? reply.questions.filter(q => q?.state === 'open'
        && questionIds(shown).includes(q.question_id)
        && reply.questions.filter(other => other.question_id === q.question_id).length === 1) : [];
      const verified = await Promise.all(candidates.map(async candidate => {
        try {
          const requestId = env.crypto.randomUUID();
          const exact = await cc.threadQuestion(namespace, candidate.question_id, requestId);
          return exactThreadQuestion(exact, requestId, id, candidate);
        } catch (_) { return null; }
      }));
      await scoped; await checkScope();
      if (ticket === questionEpoch && selectedAuthorized(id) && questionMembership(shown) === questionMembership(questionShow)) {
        questionRows = verified.filter(Boolean);
        session.rememberSources();
      }
    } catch (_) { if (ticket === questionEpoch) questionRows = []; }
    if (ticket === questionEpoch) { questionsRead = true; publishSummary(); }
  }
  async function checkTapAccess(id, valid) {
    if (!valid()) return false;
    try { await checkScope(); }
    catch (_) { return false; } // A lost scope has ended the thread already.
    if (!valid()) return false;
    try { await session.readShow(id, true); }
    catch (_) { return valid(); } // The existing show path revokes actual refusal.
    return valid();
  }
  async function verifyQuestion(target, id) {
    const captured = boundary.captureRead(), ticket = actionEpoch;
    const valid = () => ticket === actionEpoch && captured() && selectedAuthorized(id);
    if (!valid()) return false;
    try {
      const candidate = questionRows.find(q => q.question_id === target.id && q.notification_id === target.notificationId
        && questionRevision(q) === target.revisionId);
      const shown = await session.readShow(id, true);
      if (!candidate || !valid() || shown?.state !== target.threadState || !questionIds(shown).includes(candidate.question_id)
        || (session.snapshot().historyHidden && candidate.origin_thread_id !== id)) return false;
      const requestId = env.crypto.randomUUID();
      const reply = await cc.threadQuestion(namespace, candidate.question_id, requestId);
      await checkScope();
      return valid() && !!exactThreadQuestion(reply, requestId, id, candidate);
    } catch (_) { return false; }
  }
  async function revealLedgerSource(source, valid) {
    while (valid()) {
      const before = session.snapshot();
      if (ledgerSourceId(before.history, source)) return true;
      // Only proof of older rows permits a read. A kept cursor may also mean the end or an unknown.
      if (!before.started || before.hasOlder !== true || !before.nextKey || before.loading || before.error) return false;
      const cursor = JSON.stringify(before.nextKey);
      await session.loadOlder();
      const after = session.snapshot();
      if (!valid() || after.error) return false;
      // A read that leaves the cursor in place may still have brought the row.
      if (JSON.stringify(after.nextKey) === cursor) return !!ledgerSourceId(after.history, source);
    }
    return false;
  }
  async function verifyPending(target, id) {
    const generation = boundary.current().selectionGeneration;
    const current = () => !disposed && !boundary.current().threadId && generation === boundary.current().selectionGeneration
      && session.snapshot().list.some(row => row.id === id && row.threadState === target.threadState && row.rolling?.questionIds.includes(target.id));
    if (!current()) return false;
    try {
      await checkScope();
      if (!current()) return false;
      const [response, prompts] = await Promise.all([
        cc.threadShow(namespace, id, 'composite_v2', 'refresh'), cc.promptList({ open: true }),
      ]);
      const show = decodeThreadShow(response, id);
      if (!current() || show?.state !== target.threadState || !readRolling(show)?.questionIds.includes(target.id)
        || prompts?.type !== 'prompt.list.ok' || !Array.isArray(prompts.questions)) return false;
      const candidates = prompts.questions.filter(q => q.question_id === target.id);
      const [candidate] = candidates;
      if (candidates.length !== 1 || candidate.state !== 'open' || candidate.notification_id !== target.notificationId
        || questionRevision(candidate) !== target.revisionId) return false;
      const requestId = env.crypto.randomUUID();
      const status = await cc.threadQuestion(namespace, target.id, requestId);
      await checkScope();
      return current() && !!exactThreadQuestion(status, requestId, id, candidate);
    } catch (_) { return false; }
  }

  async function refreshReview() {
    if (disposed || !session || addressedRoute) return;
    const selected = boundary.current().threadId;
    const reads = [];
    if (!foregroundReads) reads.push(session.loadList({ passive: true, isCurrent: () => !disposed && !foregroundReads }));
    if (selected && selectedAuthorized(selected)) reads.push(session.refreshLatest({ refreshShow: true }));
    await Promise.allSettled(reads);
  }

  const reviews = createReviewActions({ cc, namespace, checkScope, attempts: reviewAttempts,
    nextId: () => env.crypto.randomUUID(), refresh: refreshReview,
    notice(id, message) {
      if (disposed) return;
      reviewNotice = { id, message };
      view.updatePending(message);
      if (boundary.current().threadId === id) publishSummary();
    } });
  const manage = createThreadManage({ cc, namespace, archives, nextId: () => env.crypto.randomUUID(),
    onChange(id) { if (!disposed && session && boundary.current().threadId === id) refresh(session.snapshot()); },
    async onRenamed(id) {
      if (disposed) return;
      const selected = boundary.current().threadId === id;
      await Promise.allSettled([session.loadList({ passive: true, isCurrent: () => !disposed && !foregroundReads }),
        ...(selected ? [session.refreshLatest({ refreshShow: true })] : [])]);
    },
    async onArchived(id) {
      if (disposed) return;
      const open = boundary.current().threadId === id;
      // Leaving ends this reader, so the shared list drops the thread without waiting for a new one.
      session.finishThread(id);
      if (open) onClose();
    } });
  const replace = createThreadReplace({ cc, namespace, nextId: () => env.crypto.randomUUID(), now: () => env.performance.now(),
    onChange(id) { if (!disposed && session && boundary.current().threadId === id) refresh(session.snapshot()); },
    refresh: async id => { if (!disposed && boundary.current().threadId === id) await session.refreshFiling(); },
    requests: replaceView?.requests, prompts: replaceView?.prompts });
  // The show that the open conversation was built on. Another agent needs another conversation.
  let routeShow = null;
  // Returns true when the conversation is opened anew instead of taking this show.
  function followReplacement(id, show, read) {
    if (addressedRoute || !show || show.thread_id !== id) return false;
    if (replace.observe(id, show, read) && session.snapshot().context) refresh(session.snapshot());
    if (!rerouted(routeShow, show)) { routeShow = show; return false; }
    // A recording belongs to its composer. Look again with the next show.
    if (!activeComposer?.recording?.()) {
      if (!native && !pendingAnchor) {
        const position = view.historyPosition(id);
        if (position?.key || position?.pinned) pendingAnchor = { id, position };
      }
      view.reopen(id);
    }
    return true;
  }
  const summaryActions = {
    verifyQuestion, verifyPending, sendReview: reviews.send,
    onOpen(decisions) {
      actionEpoch++; void summarySession.load();
      if (decisions) void summarySession.load({ decisions: true });
      void refreshQuestions(true);
    },
    onFilter(decisions) { actionEpoch++; void summarySession.load({ decisions }); },
    onRetry: decisions => summarySession.load({ decisions }),
    onBack: () => { actionEpoch++; },
    onMore: decisions => summarySession.load({ decisions, more: true }),
    onOlder: () => session.loadOlder(),
    coverNative: since => session.coverNative(since),
    clearExchanges: reason => session.clearExchanges(reason),
    refreshExchanges: () => session.refreshLatest({ refreshShow: true }),
    paintExchangeMedia(row) { hydrateDesignPreviews(row, fetchBlob); images.hydrate(row); },
    exchangePicture: button => images.source(button),
    async onQuestion(id, control) {
      const current = boundary.current().threadId, ticket = ++actionEpoch;
      const valid = () => ticket === actionEpoch && selectedAuthorized(current);
      try { questionEpoch++; questionPending = null; await refreshQuestions(true); } catch (_) { return false; }
      const hidden = session.snapshot().historyHidden;
      if (!valid() || !questionRows.some(q => q.question_id === id && (!hidden || q.origin_thread_id === current))) return false;
      if (!native && control && await view.jumpQuestion?.(id, control, valid)) return true;
      if (valid()) return onQuestion?.(id, control, valid);
      return false;
    },
    async onDesign(target, control) {
      const id = boundary.current().threadId, ticket = ++actionEpoch;
      const valid = () => ticket === actionEpoch && selectedAuthorized(id);
      if (!valid()) return;
      const designKey = JSON.stringify([target.questionId, target.revisionId]);
      const requestId = env.crypto.randomUUID();
      try {
        const reply = await cc.threadQuestion(namespace, target.questionId, requestId); await checkScope();
        if (!valid()) return;
        const design = reviewDesign(reply, requestId, target, id);
        if (!design) throw new Error('Design unavailable');
        const response = await env.fetch(`/api/designs/${target.projectId}/${target.revisionId}`, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
        const manifest = response.ok ? await response.json() : null; await checkScope();
        if (!valid()) return;
        const review = retainedScreens(manifest, design);
        if (!review) throw new Error('Design unavailable');
        const images = await Promise.all(review.screens.map(async screen => {
          const response = await env.fetch(screen.url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
          if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/png') throw new Error('Design unavailable');
          return { title: screen.title, blob: await response.blob() };
        }));
        await checkScope(); if (!valid()) return;
        control.showDesign({ title: review.title, screens: images }, async () => {
          if (await checkTapAccess(id, valid)) { hiddenDesigns.add(designKey); control.back(); publishSummary(); }
        }, designKey);
      } catch (_) {
        if (await checkTapAccess(id, valid)) { hiddenDesigns.add(designKey); publishSummary(); }
      }
    },
    async onSource(source, control) {
      const id = boundary.current().threadId;
      if (!selectedAuthorized(id)) return;
      const captured = boundary.captureRead(), ticket = ++actionEpoch;
      const valid = () => ticket === actionEpoch && captured() && selectedAuthorized(id);
      const key = sourceKey(source);
      if (native && await jumpNativeSource?.(id, source, control, valid)) return;
      if (!valid()) return;
      if (!native && await view.jumpSource?.(source, control, valid)) return;
      if (!valid()) return;
      const requestId = env.crypto.randomUUID();
      try {
        const reply = await cc.threadSource(namespace, id, requestId, key); await checkScope();
        const exact = decodeThreadSource(reply, key, requestId);
        if (exact && valid()) {
          if (!native && await revealLedgerSource(source, valid) && await view.jumpSource?.(source, control, valid)) return;
          if (valid()) control.showSource();
        }
        else if (await checkTapAccess(id, valid)) control.showSource();
      } catch (_) { if (await checkTapAccess(id, valid)) control.showSource(); }
    },
  };
  let refreshTimer = null, refreshEpoch = 0;
  let combinedSource = null, combinedTarget = null, combinedLink = null;
  let selectionLead = null, selectionRecord = false, selectionObserved = false, selectionLocked = false, preparationTail = Promise.resolve();
  function acquirePreparation() {
    const selected = boundary.current(), previous = preparationTail;
    let release; preparationTail = new Promise(resolve => { release = resolve; });
    let released = false;
    const unlock = () => { if (!released) { released = true; release(); } };
    return previous.then(() => {
      const current = boundary.current();
      if (disposed || selectionLocked || !selected.threadId || current.threadId !== selected.threadId
        || current.selectionGeneration !== selected.selectionGeneration || current.scope !== selected.scope
        || current.connectionGeneration !== selected.connectionGeneration) { unlock(); throw new Error('Thread selection unavailable'); }
      return unlock;
    });
  }
  function stopRefresh() {
    refreshEpoch++; browseDirty = false; browsing = false; endFilling(); early = null;
    if (refreshTimer != null) env.clearTimeout(refreshTimer);
    refreshTimer = null; combinedSource = null; combinedTarget = null; combinedLink = null;
  }
  let foregroundReads = 0, browseDelay = 5000, browsing = false, browseDirty = false;
  function enableOpening(result) {
    browseDelay = result.view === 'open_attention' && result.thread_list_changes_v1 === true ? 60000 : 5000;
    opening.enable(result.start_protocol === 'composite_v2', result.media_protocol === 'thread_media_v1',
      result.chat_spawn === true);
  }
  async function loadList() {
    // A background read must never supersede a newly created thread's lookup.
    foregroundReads++;
    try { await session.loadList({ onAccepted: enableOpening }); }
    finally {
      foregroundReads--;
      if (browseDirty) listChanged();
    }
  }
  function canBrowse(epoch) {
    const current = boundary.current();
    return !disposed && !ended && epoch === refreshEpoch && !current.threadId && !combinedSource
      && current.scope === namespace && current.connectionGeneration === initial.connectionGeneration;
  }
  function scheduleBrowse() {
    const epoch = refreshEpoch;
    if (!canBrowse(epoch) || browsing || refreshTimer != null) return;
    // The picker reads again only until its first answer, so its rows stay under the pointer.
    if (switchFrom && !session.snapshot().listWaiting) return;
    refreshTimer = env.setTimeout(() => {
      refreshTimer = null;
      listChanged();
    }, browseDelay);
  }
  function listChanged() {
    const epoch = refreshEpoch;
    if (!canBrowse(epoch)) return;
    if (host.ownerDocument.hidden) { scheduleBrowse(); return; }
    browseDirty = true;
    if (browsing || foregroundReads) return;
    if (refreshTimer != null) env.clearTimeout(refreshTimer);
    refreshTimer = null;
    browsing = true;
    const pending = browseCache?.pendingList;
    // Collapse a burst before issuing the read. A notice after issue
    // needs one fresh request, never another join of the pending list.
    queueMicrotask(async () => {
      const current = () => canBrowse(epoch) && !foregroundReads;
      try {
        if (pending) await pending.result; // The assistant may already be reading the same list.
        // Visibility gates new requests. A current refusal still withdraws hidden rows.
        if (!current() || host.ownerDocument.hidden) return;
        browseDirty = false;
        browseDelay = 5000; // Keep the short retry unless a new list confirms support.
        await session.loadList({ passive: true, isCurrent: current, onAccepted: enableOpening });
      } finally {
        if (epoch === refreshEpoch) {
          browsing = false;
          if (browseDirty) listChanged();
          else scheduleBrowse();
        }
      }
    });
  }
  let failures = 0;
  async function retryOpening(threadId, epoch) {
    let failed;
    try { failed = !await cc.threadShow(namespace, threadId, 'composite_v2', 'refresh'); }
    catch (error) { failed = !readDenied(error); }
    // An answer, also a refusal, opens the thread the ordinary way.
    if (!failed && !disposed && epoch === refreshEpoch && boundary.current().threadId === threadId) view.openChecked(threadId, true);
  }
  function scheduleRefresh(threadId, epoch) {
    if (disposed || epoch !== refreshEpoch || boundary.current().threadId !== threadId) return;
    failures = session.snapshot().stale ? failures + 1 : 0;
    refreshTimer = env.setTimeout(async () => {
      refreshTimer = null;
      if (disposed || epoch !== refreshEpoch || boundary.current().threadId !== threadId) return;
      try {
        const { stale, context } = session.snapshot();
        if (stale && !context) { await retryOpening(threadId, epoch); return; }
        // The manual-change composer already rechecks show in its serialized
        // status refresh. Reuse that reading while it still owns the route.
        const refreshed = await session.refreshLatest({ refreshShow: native, refreshFiling: !change || selectionLocked });
        if (disposed || epoch !== refreshEpoch || refreshed === false) return;
        await activeComposer?.refreshStatuses?.();
      } catch (_) {} finally { scheduleRefresh(threadId, epoch); }
    }, failures || !replace.running(threadId) ? retryPause(failures) : 2000);
  }
  // The combined source keeps its selection, but no longer owns a history or
  // composer. Passive shows cannot grant a send or replace a different route.
  function hasCombinedDetail(row) {
    // shared_view deliberately returns a successful public overview, including
    // the merge pointer. Only the authorized contextual reply has these fields.
    return row?.filing && typeof row.stream_id === 'string' && !!row.stream_id.trim()
      && typeof row.revision === 'string' && !!row.revision.trim();
  }
  async function checkCombined(id, first, tapped) {
    if (disposed || ended || (tapped && tapped !== combinedLink)) return;
    const hadLink = !!combinedLink, priorTarget = first?.merged_into || combinedTarget;
    stopRefresh();
    const epoch = refreshEpoch;
    const current = () => {
      if (disposed || ended || epoch !== refreshEpoch) return false;
      const state = session.snapshot();
      return state.selected === id && state.denied;
    };
    const read = async key => {
      const reply = await cc.threadShow(namespace, key, 'composite_v2', 'refresh');
      assertConnection();
      return decodeThreadShow(reply, key);
    };
    if (!current()) return;
    combinedSource = id; combinedTarget = priorTarget;
    if (hadLink) refresh(session.snapshot());
    try {
      await checkScope();
      if (!current()) return;
      const source = first || await read(id);
      if (!current() || !hasCombinedDetail(source) || source.state === 'unregistered') return;
      const target = source.merged_into;
      if (target === null && source.canonical_thread_id === id) {
        await checkScope();
        if (current()) view.openChecked(id);
        return;
      }
      if (source.state !== 'finished' || !/^thr-[a-f0-9]{32}$/.test(target)
        || target === id || target !== source.canonical_thread_id || (tapped && target !== tapped.id)) return;
      combinedTarget = target;
      const destination = await read(target);
      if (!current() || !hasCombinedDetail(destination) || destination.merged_into !== null
        || destination.canonical_thread_id !== target || !['open', 'parked', 'finished'].includes(destination.state)
        || !destination.title?.trim()) return;
      // A slow target response can straddle an undo or a second combination.
      const confirmed = await read(id);
      if (!current() || !hasCombinedDetail(confirmed) || confirmed.state !== 'finished' || confirmed.merged_into !== target
        || confirmed.canonical_thread_id !== target || confirmed.revision !== source.revision) return;
      await checkScope();
      if (!current()) return;
      if (tapped) { view.openChecked(target); return; }
      const link = { id: target, title: destination.title, open: () => void checkCombined(id, null, link) };
      combinedLink = link;
      refresh(session.snapshot());
    } catch (_) {
      // An unanswered or denied read has the same presentation as a missing thread.
    } finally {
      if (current()) refreshTimer = env.setTimeout(() => void checkCombined(id), 5000);
    }
  }
  // The service says this thread is finished. Its view closes for good, and what was not sent stays where it is kept.
  // A recording or a message on its way ends first.
  let finishedId = null, closedOnce = false;
  function closeFinished(id) {
    if (closedOnce || disposed || finishedId !== id || boundary.current().threadId !== id) return;
    if (activeComposer?.leaving?.() || (native && nativeLeaving?.())) { env.setTimeout(() => closeFinished(id), 250); return; }
    // Once for each opening: the list without this thread makes the session read it again.
    closedOnce = true;
    session.finishThread(id); onClose();
  }
  // The only way this panel ends its open thread. Without a thread it ends the panel too.
  function endThread(reason, threadId) {
    if (!threadId && (disposed || ended)) return;
    clearSummary();
    stopRefresh(); selectionLocked = true; lastShow = null; sends = new Map();
    factsShowEpoch++; factsAcceptedShow = null;
    if (!threadId) { ended = true; boundary.invalidate(); session?.clear(); onScopeLost(); return; }
    boundary.select(null);
    if (native) onBinding?.(threadId, null);
    session.denySelection(threadId, reason);
    onRevoke?.(threadId);
  }
  async function checkScope(detached = false) {
    const value = await cc.threadScopeGet();
    // An answer that did not come in time says nothing about the account.
    if (value === undefined) throw Object.assign(new Error('Thread read interrupted'), { code: 'thread_read_interrupted' });
    if ((!detached && disposed) || scopeLost(value, scope)
      || (!detached && (boundary.current().scope !== namespace || boundary.current().connectionGeneration !== initial.connectionGeneration))) {
      endThread('scope');
      throw new Error('Thread scope unavailable');
    }
  }
  // Blob and transcription calls use the Web bridge, which can change accounts.
  const scoped = name => async payload => {
    await checkScope();
    const result = await cc[name](payload);
    await checkScope();
    return result;
  };
  const media = {chatUploadBlob: scoped('chatUploadBlob'), chatTranscribeBlob: scoped('chatTranscribeBlob')};
  const fetchBlob = scoped('chatFetchBlob');
  const images = createImageAttachments(fetchBlob);
  const scopedStore = { async transact(work) {
    await checkScope(); const result = await store.transact(work); await checkScope(); return result;
  } };
  // Previously accepted keystrokes may finish after an ordinary close or
  // selection switch, but only under the same still-authenticated socket scope.
  const detachedStore = { async transact(work) {
    await checkScope(true); const result = await store.transact(work); await checkScope(true); return result;
  } };
  const draftOutbox = createThreadOutbox({ store: detachedStore, scope: namespace, clientId: 'web-profile' });
  const draftQueue = createThreadDraftQueue({ namespace, outbox: draftOutbox });
  // The agent's own chat and the thread itself keep the words of a thread in their own place. At every opening
  // the composer that takes messages now gets what lies in the other place or still under an agent.
  // A plain change of lead moves nothing: there the words come back only by choice.
  let returnChat;
  let placedFace = null, placing = Promise.resolve(), chatDraft = null, formerChat, onItsWay = null, ledgerBox = null, returning = false;
  function placeDraft(id, face, lead) {
    if (!threadDrafts || addressedRoute || placedFace === face) return placing;
    placedFace = face;
    return placing = placing.then(() => gatherDraft(id, face, lead)).catch(() => { /* The words stay where they were written. */ });
  }
  // A message was refused after its box was empty, and its agent's chat is no longer the thread's. Nobody sees its row
  // here, so its words and pictures go on in the open box, then the row goes. Until the box can take them they stay in it.
  async function returnUnsent() {
    const id = boundary.current().threadId;
    if (returning || !threadDrafts || addressedRoute || (!returnChat && !ledgerBox)) return;
    returning = true;
    try {
      while (!disposed && id && boundary.current().threadId === id) {
        if (native && (!returnChat || !chatDraft)) return;
        const rows = threadDrafts.unsent(namespace, id);
        // A refusal for the current agent already has a visible row. A previous
        // agent's refused text follows the thread, never the agent's separate chat.
        const item = native ? rows.find(row => !row.attachments.length && row.streamId
          && (row.streamId !== returnChat.stream_id || row.generation !== returnChat.generation)) : rows[0];
        if (!item) return;
        if (native) {
          if (chatDraft.claim.held) { await chatDraft.claim.settled(); continue; }
          chatDraft.text = chatDraft.returnedText(chatDraft.text, item.text, item.order);
          chatDraft.version++;
          chatDraft.pictures.say();
          await chatDraft.save();
        } else {
          const images = item.attachments.map(({ key, mime, width, height, bytes }) => ({ key, mime, width, height, bytes }));
          if (ledgerBox?.id !== id || !await ledgerBox.bring(item.text, images, [], item.order)) return;
        }
        threadDrafts.returned(item.id);
      }
    } catch (_) { /* The words stay in the row. */ } finally { returning = false; }
  }
  const unwatchUnsent = threadDrafts?.watch?.(() => { void returnUnsent(); });
  const draftSaver = id => function save() {
    const { version } = this;
    return draftQueue.save(threadDraftKey(id), this.claim.words(this.text), undefined, this.pictures.items.flatMap(item => item.saved || []), () => version !== this.version, this.pictures.missing())
      .catch(() => { /* The queue keeps the words for this page. */ });
  };
  async function gatherDraft(id, face, lead) {
    const open = chatDraft, version = open?.version;
    const key = threadDraftKey(id), [to, from] = face === 'thread' ? [id, key] : [key, id];
    const [kept, rest] = await Promise.all([to, from].map(place => draftQueue.load(place, draftOutbox)));
    const pictures = pagePictures(env, namespace, to), left = pagePictures(env, namespace, from);
    let text = kept.text || '', images = kept.attachments || [], incoming = [];
    // The words of a message on its way are no draft. They come back only if it is refused.
    onItsWay = face === 'thread' ? threadDrafts.sending(namespace, id) : null;
    if (onItsWay) return;
    if (face !== 'change') {
      const former = new Set(session.snapshot().history.filter(row => row.subjectKind === 'direct_reply').map(row => row.author)).add(formerChat);
      former.delete(lead); former.delete(undefined);
      const agents = threadDrafts.take(namespace, lead, [...former], face === 'chat');
      incoming = [rest.text, ...agents.map(draft => draft.text)].filter(Boolean);
      for (const source of [left, ...agents.map(draft => draft.pictures)]) {
        // A thread takes pictures only.
        const items = source.items.filter(item => !isDocument(item));
        pictures.adopt(items); source.drop(items, true);
      }
      const missing = [...rest.missing || [], ...agents.flatMap(draft => draft.leftOut)];
      pictures.leaveOut(missing); left.forgetLeftOut();
      if (incoming.length || rest.attachments || missing.length) {
        text = [text, ...incoming].filter(Boolean).join('\n'); images = [...images, ...rest.attachments || []];
        // The other place gives its words up only once they are kept here.
        await draftQueue.save(to, text, undefined, images, undefined, [...kept.missing || [], ...missing])
          .then(() => (rest.text || rest.attachments || rest.missing) && draftQueue.save(from, '')).catch(() => {});
      }
    }
    if (face === 'thread') return;
    pictures.restore(images); pictures.leaveOut(kept.missing);
    // The box was open meanwhile: words typed in it since are newer than the stored ones.
    const typed = !!open && open.version !== version;
    chatDraft = threadDrafts.open(namespace, id, { text, incoming, typed, pictures, returnedText: createReturnedText(), save: draftSaver(id) });
    if (open) pictures.say();
    if (typed) void chatDraft.save();
  }
  // A message that left the agent's chat was refused after the thread opened: its words go on in the open box.
  async function bringBack(id, composer) {
    const key = threadDraftKey(id), left = pagePictures(env, namespace, key);
    const { text, attachments = [] } = await draftQueue.load(key, draftOutbox), { items } = left;
    if (!text && !items.length) return;
    if (!await composer.bring(text || '', attachments, items)) return;
    left.drop(items, true);
    await draftQueue.save(key, '');
  }
  const chat = createThreadChat({ namespace, store: scopedStore, cc });
  const leftOutbox = createThreadOutbox({ store: detachedStore, scope: namespace, clientId: 'web-profile' });
  const unused = createUnusedChats({ cc, env, namespace, store: detachedStore, nextId: () => env.crypto.randomUUID(),
    async waiting(id, lead) {
      for (const place of [id, threadDraftKey(id)]) {
        const draft = await draftQueue.load(place, leftOutbox);
        if (draft.text || draft.attachments?.length || draft.missing?.length || draft.failed
          || pagePictures(env, namespace, place).items.length) return true;
      }
      return !!threadDrafts?.waiting(namespace, id, lead?.stream_id);
    },
    onGone(id) { if (!disposed) session.finishThread(id); } });
  let native = false, change = null;
  let pendingAnchor = null, replacing = null;
  // The show in use was read in this opening. Before that it is the one the thread was left with.
  let freshShow = false;
  const currentChange = () => change && leadChange(boundary.current().threadId, change);
  async function startChat(choice) {
    try {
      const receipt = await chat.start(choice);
      await loadList();
      if (disposed || !session.snapshot().list.some(row => row.id === receipt.id)) throw new Error();
      await receipt.complete();
      if (!disposed) view.open(receipt.id);
      return { ok: true };
    } catch (error) {
      if (error?.rejected) throw error;
      return { ok: false, error: 'Try again.' };
    }
  }
  const opening = threadOpeningView({ doc: host.ownerDocument, env, cc, media, namespace, recorderOptions,
    store: scopedStore, checkScope, onNew: () => onNavigate?.(null, startChat), async refresh(openId) {
      await loadList();
      if (!disposed && openId && !boundary.current().threadId) view.open(openId);
    } });
  function assertConnection() {
    const connection = cc.webConnectionState?.();
    if (disposed || boundary.current().scope !== namespace || boundary.current().connectionGeneration !== initial.connectionGeneration
      || (connection && (!connection.open || String(connection.epoch) !== initial.connectionGeneration))) {
      endThread('scope'); throw new Error('Thread scope unavailable');
    }
  }
  const request = async (payload, passive = false, filingOnly = false, listTicket = null) => {
    const started = boundary.current();
    const showRequest = payload.type === 'thread_ledger.thread.show';
    const factsTicket = showRequest && !filingOnly ? ++factsShowEpoch : null;
    const filingTicket = showRequest ? ++filingShowEpoch : null;
    try {
      if (payload.type === 'thread_ledger.thread.list') {
        const reply = await (readList ? readList(initial, passive, listTicket) : cc.threadList(namespace, payload.view, ...(passive ? ['refresh'] : [])));
        assertConnection(); return reply;
      }
      if (payload.type === 'thread_ledger.thread.show') {
        const selection = boundary.current(), read = replace.nextRead();
        const result = await cc.threadShow(namespace, payload.thread_id, 'composite_v2', ...(filingOnly ? ['refresh'] : []));
        assertConnection();
        if (readDenied(result)) throw result;
        const decoded = decodeThreadShow(result, payload.thread_id);
        const now = boundary.current();
        const selected = now.threadId === payload.thread_id && now.selectionGeneration === selection.selectionGeneration;
        if (!disposed && !addressedRoute && selected && filingTicket >= filingBindingTicket && decoded?.merged_into) {
          endThread('withdrawn', payload.thread_id);
          void checkCombined(payload.thread_id, decoded);
          return result;
        }
        if (!disposed && !addressedRoute && selected && filingTicket >= filingBindingTicket) {
          finishedId = isFinishedThread(decoded) ? payload.thread_id : null;
          if (finishedId) { closeFinished(finishedId); return result; }
        }
        if (!disposed && selectionObserved && selected && filingTicket >= filingBindingTicket
          && ((result?.type === 'thread_ledger.thread.show.ok' && result.thread_id === payload.thread_id && result.state === 'unregistered')
            || decoded?.merged_into || (decoded && decoded.canonical_thread_id !== payload.thread_id))) {
          endThread('withdrawn', payload.thread_id);
          return result;
        }
        const signature = filingBindingKey(decoded);
        if (selected) {
          if (filingTicket < filingBindingTicket && signature !== filingBinding) throw new Error('Thread binding changed');
          if (filingTicket >= filingBindingTicket) {
            if (filingBinding !== null && signature !== filingBinding) {
              if (native) session.clearExchanges('withdrawn');
              session.invalidateFiling(payload.thread_id); session.keepOpening(payload.thread_id); clearSummary(payload.thread_id);
            }
            filingBinding = signature; filingBindingTicket = filingTicket;
            const previousQuestions = questionMembership(questionShow);
            questionShow = decoded ? result : null;
            // Keep the existing note mounted during revalidation only when
            // the accepted binding and the entire projection are unchanged.
            const unchanged = recapShow?.rolling?.recap
              && JSON.stringify(recapShow.rolling.recap) === JSON.stringify(questionShow?.rolling?.recap);
            recapShow = filingTicket === filingShowEpoch && signature && signature === recapBinding
              && (filingOnly || unchanged) ? questionShow : null;
            if (selectedAuthorized(payload.thread_id)) {
              publishSummary();
              if (previousQuestions !== questionMembership(questionShow)) void refreshQuestions();
            }
          }
        }
        // Ledger filing refresh uses the authorized contextual read without
        // changing the composer's captured send capability or detail facts.
        if (selected && filingTicket >= filingBindingTicket && followReplacement(payload.thread_id, decoded, read)) return result;
        if (filingOnly) return result;
        const binding = await chat.resolve(payload.thread_id, result, () => {
          assertConnection();
          const active = boundary.current();
          return active.threadId === payload.thread_id && active.selectionGeneration === selection.selectionGeneration
            && factsTicket === factsShowEpoch && filingTicket === filingBindingTicket;
        });
        if (selected) formerChat = binding.prior?.stream_id;
        if (selected && binding.chat) await placeDraft(payload.thread_id, 'chat', binding.chat.stream_id);
        else if (selected && binding.change) await placeDraft(payload.thread_id, 'change');
        const current = boundary.current();
        if (!disposed && current.threadId === payload.thread_id && current.selectionGeneration === selection.selectionGeneration
          && !(factsAcceptedShow && factsAcceptedShow.ticket > factsTicket)) {
          if (filingTicket < filingBindingTicket && signature !== filingBinding) throw new Error('Thread binding changed');
          const eligible = boundary.applyShow(result), { lead, record } = boundary.current();
          if (factsTicket === factsShowEpoch) {
            const prior = factsAcceptedShow?.reply;
            if (prior && (prior.append_protocol !== result.append_protocol
              || prior.lead?.stream_id !== result.lead?.stream_id || prior.lead?.generation !== result.lead?.generation
              || prior.chat?.stream_id !== result.chat?.stream_id || prior.chat?.generation !== result.chat?.generation
              || prior.append_target?.stream_id !== result.append_target?.stream_id
              || prior.append_target?.generation !== result.append_target?.generation)) session.invalidateDetailFacts();
            factsAcceptedShow = decoded ? { reply: result, ticket: factsTicket } : null;
          }
          // Only a fresh, authorized ledger route can retire the native face.
          // Once shown, pin that lead even for V2, whose append target is null.
          const switchRoute = !change && eligible && binding.change && (native || !selectionObserved)
            && leadChange(payload.thread_id, binding.change);
          if (switchRoute) {
            change = binding.change; returnChat = null;
            native = false; selectionLocked = false; selectionObserved = false;
            onBinding?.(payload.thread_id, null);
          }
          if (change && (!currentChange() || change.lead.stream_id !== binding.change?.lead.stream_id
            || change.lead.generation !== binding.change?.lead.generation
            || change.prior.stream_id !== binding.change?.prior.stream_id
            || change.prior.generation !== binding.change?.prior.generation)) selectionLocked = true;
          if (!selectionObserved) {
            selectionObserved = true;
            selectionRecord = record;
            if (lead) selectionLead = { ...lead };
          }
          if (!eligible || record !== selectionRecord || (!record && (!lead || !selectionLead
            || selectionLead.stream_id !== lead.stream_id || selectionLead.generation !== lead.generation))) selectionLocked = true;
          if (addressedRoute) {
            const route = replyRoute(decoded, payload.thread_id);
            if (JSON.stringify(route) !== JSON.stringify(addressedRoute)) selectionLocked = true;
          }
          lastShow = result; freshShow = true;
          if (switchRoute) activeComposer?.reveal();
          if (!change) native ||= binding.native || !!binding.change;
          if (native) {
            selectionLocked = true;
            returnChat = binding.chat;
            onBinding?.(payload.thread_id, binding.chat, result.promise_receipts);
            void returnUnsent();
          }
          if (filingTicket === filingShowEpoch && questionShow === result) {
            const verified = native ? binding.chat : !result.chat && !binding.change;
            recapBinding = verified ? signature : null;
            recapShow = recapBinding ? result : null;
            if (result.rolling?.recap) publishSummary();
          }
        }
        return result;
      }
      if (payload.type === 'thread_ledger.timeline') {
        const result = await cc.threadTimeline(namespace, payload.thread, payload.after_key || null, true);
        assertConnection();
        if (readDenied(result)) throw result;
        if (native) await checkScope();
        return result;
      }
      throw new Error('Unsupported thread read');
    } catch (error) {
      const now = boundary.current();
      const superseded = started.threadId !== now.threadId || started.selectionGeneration !== now.selectionGeneration;
      // An earlier contextual read may finish after a newer authorized show.
      // Its result must not revoke the newer read's facts or selection.
      const olderShow = factsTicket !== null && factsAcceptedShow?.ticket > factsTicket;
      if (!disposed && !superseded && !olderShow && (filingTicket === null || filingTicket >= filingBindingTicket)) {
        // Keep the question controller intact on a failed refresh. A late
        // success from an older request cannot restore this revision.
        if (showRequest && filingTicket === filingShowEpoch && now.threadId === payload.thread_id) {
          recapShow = null;
          publishSummary();
        }
        if (factsTicket !== null && factsTicket === factsShowEpoch) {
          factsAcceptedShow = null; session.invalidateDetailFacts();
        }
        if (readDenied(error) && now.threadId && (payload.thread_id ?? payload.thread) === now.threadId)
          endThread('refused', now.threadId);
        let answer;
        try { answer = await cc.threadScopeGet(); } catch (_) {}
        if (scopeLost(answer, scope)) endThread('scope');
      }
      throw error;
    }
  };
  function refresh(state, { filingOnly = false } = {}) {
    if (disposed || !view) return;
    if (addressedRoute) {
      if (state.denied) {
        if (addressedDelivery) { addressedDelivery.replaceChildren(); addressedDelivery.hidden = true; }
        void activeComposer?.dispose();
        host.textContent = 'Thread unavailable';
      } else if (addressedDelivery) {
        renderLedgerDelivery(addressedDelivery, state.history, sends, state.latestAccepted);
        images.hydrate(addressedDelivery);
        activeComposer?.historyRendered(addressedDelivery);
      }
      return;
    }
    // The fresh page that replaces a saved one can be shorter. Take the present place along.
    if (replacing && replacing === state.selected && !state.provisional && !pendingAnchor) {
      const position = view.historyPosition(replacing);
      if (position?.key || position?.pinned) pendingAnchor = { id: replacing, position };
    }
    replacing = state.provisional ? state.selected : null;
    // A first opening that ends now brings its rows, whatever asked for this.
    const wasFilling = !!filling, held = isFilling(state);
    if (wasFilling && !held) filingOnly = false;
    if (state.denied || state.historyHidden || native) pendingAnchor = null;
    let switchPosition = null;
    const anchor = pendingAnchor;
    if (!filingOnly && anchor && anchor.id === state.selected && selectedAuthorized(state.selected)) {
      switchPosition = ledgerPosition(state.history, anchor.position);
      if (switchPosition) {
        pendingAnchor = null;
        session.rememberPosition(state.selected, switchPosition);
      } else if (state.timelineComplete || state.error) {
        pendingAnchor = null;
      } else if (state.hasOlder && state.nextKey && !state.loading) {
        // Continue through the normal authorized reader. Never repeat a stalled cursor.
        const cursor = JSON.stringify(state.nextKey);
        if (cursor !== anchor.cursor) {
          anchor.cursor = cursor;
          void Promise.resolve().then(() => {
            if (anchor === pendingAnchor && selectedAuthorized(anchor.id)) return session.loadOlder();
          }).catch(() => {});
        }
      }
    }
    if (!state.selected && boundary.current().threadId) { boundary.select(null); lastShow = null; clearSummary(); }
    if (state.selected && selectedAuthorized(state.selected) && summaryBinding !== filingBinding) {
      summaryBinding = filingBinding; void summarySession.load(); void refreshQuestions(); void refreshCatalog();
    }
    keepOpening(state);
    const rows = state.list.slice();
    // Only the detail face can use this placeholder. It never enters the
    // browser, destination list or outbox, and show still owns authority.
    if (state.selected && !rows.some(row => row.id === state.selected)) {
      rows.push({ id: state.selected, title: '' });
    }
    const combined = state.denied && combinedSource === state.selected ? combinedLink : null;
    const hue = state.context?.hue || 'neutral';
    const markHue = state.selected ? onFiling?.(state.selected, hue) ?? hue : 'neutral';
    view.update(rows.map(row => row.id !== state.selected ? row : {
      ...row, ...(state.context || {}),
      subtitle: state.context && !state.denied && selectedAuthorized(state.selected) && lastShow.lead_qualifies === true
        ? modelAndEffort(replaceView?.agent?.(shownLead(lastShow))) : '',
      ...summaryModel(state), hue: markHue, combined,
      title: combined ? 'Combined into ' + combined.title : shownTitle(state) || (state.error ? 'Thread unavailable' : row.title),
      history: held ? [] : native ? state.history.filter(row => !linkedEntry(row, lastShow)) : state.history,
      sends, waitingFor: replace.waitingFor(state.selected), latestAccepted: state.latestAccepted,
      historyError: !!state.error && !combined, historyWaiting: held || (!state.started && !state.error && !state.denied),
      historyRevoked: state.denied, switchPosition, historyPosition: state.cachedPosition, hasOlder: state.hasOlder, loadingOlder: state.loading,
    }), { filingOnly, waiting: state.listWaiting, denied: state.listDenied });
    if (state.selected && state.started && !held && !native && !lastShow?.chat && !state.denied && !state.error && selectedAuthorized(state.selected))
      activeComposer?.keepRoom?.(shownTitle(state));
    if (state.selected && selectedAuthorized(state.selected)) onSummary?.(state.selected, summaryModel(state), summaryActions);
  }
  const browseCache = cacheFor?.(initial);
  session = createFixtureReadAdapter({ request, env, onChange: refresh, getInventory, filings: filingsFor?.(initial),
    cache: browseCache, ownsCache,
    currentQuestions: () => questionRows.filter(q => questionIds(questionShow).includes(q.question_id)),
    onHistoryHidden() { actionEpoch++; },
    onSourceDenied(id, separate = false) {
      if (combinedSource && (id === combinedSource || id === combinedTarget)) stopRefresh();
      const reread = questionPending || (separate && questionRows.some(q => q.origin_thread_id === id));
      questionEpoch++; questionPending = null; actionEpoch++;
      questionRows = questionRows.filter(question => question.origin_thread_id !== id);
      if (reread) void refreshQuestions(true);
    },
    onScopeLost: () => endThread('scope'), onSelectionLost(id, reason) { if (boundary.current().threadId === id) endThread(reason, id); },
    requestList: readList && ((ticket, passive) => request({ type: 'thread_ledger.thread.list', view: 'open_attention' }, passive, false, ticket)),
    factsCurrent(reply, threadId) {
    const current = boundary.current();
    const connection = cc.webConnectionState?.();
    return !disposed && factsAcceptedShow?.reply === reply && current.threadId === threadId && current.scope === namespace
      && (!connection || (connection.open && String(connection.epoch) === initial.connectionGeneration))
      && current.connectionGeneration === initial.connectionGeneration;
  } });
  function mountComposer(hostNode, thread, _drafts, conversation) {
    let closed = false, composer = null;
    const threadId = thread.id, ready = selectedReady;
    // The box of a thread left a moment ago stands at once, as a picture. The real one takes its place when it can take words.
    const kept = !addressedRoute && !session.opening(threadId)?.chat && session.opening(threadId)?.composer || null;
    let picture = kept, swapped = false;
    const showPicture = () => { hostNode.before(picture); hostNode.hidden = true; };
    if (picture) showPicture();
    const swap = () => { swapped = true; picture?.remove(); if (!closed) { hostNode.hidden = false; composer?.fit?.(); } };
    const refreshHistory = () => { void session.refreshLatest(); };
    let started = false;
    const activate = async () => {
      if (started) return;
      if (closed || disposed || boundary.current().threadId !== threadId) return;
      if (native || (addressedRoute && (selectionLocked || !lastShow))) {
        picture?.remove();
        if (addressedRoute) hostNode.textContent = 'Thread unavailable';
        else hostNode.hidden = true;
        return;
      }
      started = true;
      if (!picture) hostNode.hidden = false;
      const readCurrent = boundary.captureRead();
      const confirmationReads = new Map();
      const latestRead = () => session.snapshot().latestRequested;
      const onConfirmed = (id, position) => { if (!confirmationReads.has(id)) confirmationReads.set(id, position); };
      let writeCapability = null;
      try { if (!selectionLocked) writeCapability = boundary.capture(); } catch (_) {}
      const outbox = createThreadOutbox({ store: scopedStore, scope: namespace, clientId: 'web-profile' });
      const canWrite = (capability, intent) => !selectionLocked && capability?.isCurrent(intent) === true
        && (!change || !!currentChange());
      const actions = createThreadActions({ outbox, isCurrent: intent => canWrite(writeCapability, intent),
        captureWrite: () => { const captured = writeCapability; return intent => canWrite(captured, intent); },
        isCurrentRead: readCurrent, allowDetachedReceipts: true, latestRead, onConfirmed, nextId: () => env.crypto.randomUUID(),
        online: () => env.navigator?.onLine !== false,
        transport(prefix, payload) {
          const { thread_id, original_request_id, request_id } = payload;
          switch (prefix) {
            case 'thread_ledger.thread.append.v1':
            case 'thread_ledger.thread.append.v2': return cc.threadAppend(namespace, payload);
            case 'thread_ledger.thread.append.status': return cc.threadStatus(namespace, thread_id, original_request_id, request_id);
            case 'thread_ledger.thread.append.status.v2': return cc.threadStatusV2(namespace, thread_id, original_request_id, request_id);
            case 'thread_ledger.thread.pending.v2': return cc.threadPending(namespace, thread_id, request_id, payload.after_key);
            default: throw new Error('Unsupported thread command');
          }
        } });
      const selectedState = session.snapshot();
      const composerThread = selectedState.error && !selectedState.context ? { ...thread, title: 'Thread unavailable' } : thread;
      if (lastShow && leadsByThread(lastShow)) await placeDraft(threadId, 'thread', shownLead(lastShow)?.stream_id);
      const mounted = await conversation.composeLedger(hostNode, { thread: composerThread, outbox, draftQueue, actions, env, pictures: pagePictures(env, namespace, threadId), recorderOptions, confirmationReads, latestRead,
        leadChange: change ? currentChange : null, transcriptHost: addressedVoice,
        recordEnabled: selectionRecord, cc: media, mediaEnabled: selectionRecord && lastShow?.media_protocol === 'thread_media_v1',
        pendingEnabled: selectionRecord || (selectedState.context && lastShow?.pending_protocol === 'composite_v2'),
        onSends(next) {
          if (closed || disposed || !readCurrent()) return;
          onDeliveryStates(next);
          if (sends.size === next.size && [...next].every(([id, turn]) => {
            const prior = sends.get(id);
            return prior && prior.local === turn.local && prior.happenedAt === turn.happenedAt && prior.confirmedAfter === turn.confirmedAfter && prior.sendState === turn.sendState
              && prior.receiptCaption === turn.receiptCaption && prior.waiting === turn.waiting && prior.optimisticId === turn.optimisticId;
          })) return;
          sends = next;
          refresh(session.snapshot());
        },
        onReply: refreshHistory, onSaved: refreshHistory, onDelivery,
        isCurrent: () => canWrite(writeCapability), isCurrentRead: readCurrent, acquirePreparation,
        getShow: async () => {
          if (!readCurrent() || selectionLocked) throw new Error('Thread unavailable');
          try {
            await session.readShow(threadId);
          } catch (error) {
            if (change) writeCapability = null;
            throw error;
          }
          if (!readCurrent() || finishedId === threadId) throw new Error('Thread unavailable');
          if (selectionLocked) {
            writeCapability = null; throw new Error('Thread destination changed. Reselect the thread.');
          }
          try { writeCapability = boundary.capture(); } catch (_) { writeCapability = null; }
          if (!writeCapability?.isCurrent() || !lastShow) throw new Error('Thread unavailable');
          return lastShow;
        },
        makeIntent: (id, input, show, decision, media, requestId) => {
          const intent = { thread_id: id, request_id: requestId || env.crypto.randomUUID(), input, ...media, ...(decision && {closed_decision: decision}) };
          return selectionRecord ? threadRecordAppend(intent) : { ...intent, expected_lead: { ...show.append_target } };
        } });
      if (closed || disposed || !readCurrent()) { actions.invalidate(); await mounted.dispose(); }
      else {
        composer = { async dispose() { actions.invalidate(); await mounted.dispose(); },
          async refreshStatuses() { await mounted.refreshStatuses(); },
          setPlaceholder: mounted.setPlaceholder, picture: mounted.picture, fit: mounted.fit, recording: mounted.recording, cancelRecording: mounted.cancelRecording, leaving: mounted.leaving,
          historyRendered(node) { mounted.historyRendered(node, session.snapshot().latestAccepted); } };
        swap();
        ledgerBox = { id: threadId, bring: mounted.bring };
        if (filling?.id === threadId) { filling.composed = true; if (!isFilling(session.snapshot())) refresh(session.snapshot()); }
        void returnUnsent();
        void onItsWay?.then(() => bringBack(threadId, mounted)).catch(() => { /* The words stay where they were written. */ });
        if (host.ownerDocument.activeElement === host.ownerDocument.body && !host.closest('[hidden]'))
          hostNode.querySelector('[data-next-message]')?.focus();
      }
    };
    const reveal = () => void ready.then(activate).catch(() => {
      if (closed || disposed) return;
      swap(); hostNode.textContent = 'Thread draft unavailable.';
      if (filling?.id === threadId) { filling.composed = true; if (!isFilling(session.snapshot())) refresh(session.snapshot()); }
    });
    reveal();
    const control = { reveal,
      // Messages that stand before the box can take words leave its room free.
      keepRoom(title) {
        if (picture || swapped || closed || addressedRoute) return;
        picture = emptyComposerPicture(hostNode, { placeholder: `Message ${title}`, media: selectionRecord && lastShow?.media_protocol === 'thread_media_v1' });
        showPicture();
      },
      picture() { return composer ? composer.picture() : kept; }, async dispose() { closed = true; picture?.remove(); if (activeComposer === control) { activeComposer = null; ledgerBox = null; } await composer?.dispose(); },
      async refreshStatuses() { await composer?.refreshStatuses?.(); },
      setPlaceholder(value) { composer?.setPlaceholder?.(value); },
      recording() { return composer?.recording?.(); },
      cancelRecording() { return composer?.cancelRecording?.(); },
      leaving() { return composer?.leaving?.(); },
      historyRendered(node) { composer?.historyRendered?.(node); } };
    activeComposer = control; return control;
  }
  const markers = promiseMarkers(cc, env);
  function selectThread(id) {
      if (!addressedRoute) { void unused.leave(); unused.open(id); }
      chatDraft = null;
      if (pendingAnchor?.id !== id) pendingAnchor = null;
      stopRefresh(); markers.clear(); sends = new Map(); native = false; change = null; failures = 0;
      selectionLead = null; selectionRecord = false; selectionObserved = false; selectionLocked = false; preparationTail = Promise.resolve();
      factsShowEpoch++; factsAcceptedShow = null;
      filingBinding = null; filingBindingTicket = ++filingShowEpoch;
      const kept = id && !addressedRoute ? session.opening(id) : null;
      boundary.select(id); lastShow = null; freshShow = false; clearSummary(id, kept?.summary);
      finishedId = null; closedOnce = false;
      routeShow = null; placedFace = null; onItsWay = null; ledgerBox = null; returnChat = null;
      if (!id) { session.deselect(); selectedReady = Promise.resolve(); listChanged(); return; }
      const epoch = refreshEpoch;
      const cached = session.hasCachedPage(id);
      if (kept) restoreOpening(id, kept);
      else if (!addressedRoute) { if (!cached) filling = { id, timer: null, late: false, composed: false }; readEarly(id); }
      let showReady;
      if (cached) selectedReady = new Promise(resolve => { showReady = resolve; });
      const complete = Promise.resolve().then(() => {
        if (kept?.chat && epoch === refreshEpoch && boundary.current().threadId === id) restoreChat(id, kept);
        return session.select(id, showReady);
      }).finally(() => {
        showReady?.(); scheduleRefresh(id, epoch);
      });
      if (!cached) selectedReady = complete;
  }
  if (addressedRoute) {
    host.replaceChildren();
    if (addressedVoice) {
      addressedDelivery = host.ownerDocument.createElement('div');
      addressedDelivery.className = 'assistant-thread-delivery';
      addressedDelivery.hidden = true; addressedVoice.append(addressedDelivery);
    }
    view = { destroy() { addressedDelivery?.remove(); return activeComposer?.dispose(); } };
    selectThread(initialThreadId);
    const thread = { id: initialThreadId, title: '' };
    void selectedReady.then(() => {
      if (!disposed && boundary.current().threadId === initialThreadId) {
        thread.title = session.snapshot().context?.title || 'Thread';
        mountComposer(host, thread, undefined, addressedConversation);
      }
    });
    return { invalidateFiling: id => session.invalidateFiling(id),
      recording: () => activeComposer?.recording(),
      cancelRecording: () => activeComposer?.cancelRecording(),
      destroy() {
        if (disposed) return; disposed = true; replace.destroy(); unwatchUnsent?.(); stopRefresh(); opening.dispose(); boundary.invalidate();
        session.destroy(); clearSummary();
        return Promise.resolve(view.destroy()).catch(() => {}).then(() => draftQueue.close(chatDraft?.claim.settled())).finally(() => store.close());
      } };
  }
  view = mountThreads(host, { summaryActions, replaceView: replaceView && { ...replaceView, media, recorderOptions }, questionController, browseState: browseStateFor?.(initial), icons, switchFrom, onFullScreen, onNavigate, onSwitch, attachTranscriptScroll, onClose, opening: opening.node, conversation: {
      actions: { historyRendered(node) { activeComposer?.historyRendered(node); } },
      extras: { resolvedQuestions, paintMedia(node, entries) {
        hydrateDesignPreviews(node, fetchBlob);
        images.hydrate(node);
        node.ownerDocument.defaultView?.PentacleChatView?.hydrateVideoAttachments(node);
        markLinks(node);
        markers.showHistory(node, 'thread', boundary.current().threadId, entries);
      } },
    },
    onHistoryPosition(id, position) {
      session.rememberPosition(id, position);
      const kept = session.opening(id);
      if (kept) session.keepOpening(id, { ...kept, composer: activeComposer?.picture?.() });
    },
    mountDraftComposer: mountComposer, composerNote: '', onOlder: () => { void session.loadOlder(); },
    onOrder: scheduleBrowse,
    onSelect: selectThread });
  let notificationKey = '', notificationIds = '', pendingKey = '';
  const unsubscribeQuestions = questionController?.()?.subscribe?.(snapshot => {
    const visible = (snapshot?.list || []).filter(item => !['sent', 'answered', 'closed'].includes(item.state?.phase));
    const next = JSON.stringify(visible.map(item => [item.id, item.notification?.notification_id, item.title, item.card?.design?.revision_id]));
    if (pendingKey !== next) {
      const changed = pendingKey !== '';
      pendingKey = next;
      view.updatePending();
      if (changed) listChanged();
    }
    followNotifications(visible);
  }) || (() => {});
  function followNotifications(visible) {
    const ids = new Set(questionIds(questionShow)), asked = JSON.stringify([...ids].sort());
    const mine = visible.filter(item => ids.has(item.id));
    const key = JSON.stringify(mine.map(item => [item.id,
      item.notification?.notification_id, item.notification?.question?.state, item.card?.design?.revision_id]).sort());
    if (key === notificationKey) return;
    // Other questions than last time came with the thread's details, and those read them already.
    if (asked !== notificationIds) {
      if (questionPending) { void questionPending.then(() => { if (!disposed) followNotifications(visible); }); return; }
      const read = new Set(questionRows.map(row => row.notification_id));
      notificationIds = asked;
      if (mine.every(item => read.has(item.notification?.notification_id))) { notificationKey = key; return; }
    }
    const prior = notificationKey; notificationKey = key;
    if (prior && ids.size && selectedAuthorized(boundary.current().threadId)) {
      questionEpoch++; questionPending = null; void refreshQuestions(true);
    }
  }
  const unsubscribeInventory = subscribeInventory(() => {
    if (disposed) return;
    const current = boundary.current();
    const connection = cc.webConnectionState?.();
    if (current.scope !== namespace || current.connectionGeneration !== initial.connectionGeneration
      || (connection && (!connection.open || String(connection.epoch) !== initial.connectionGeneration))) {
      endThread('scope'); return;
    }
    session.refreshInventory({ invalidateFacts: !getInventory().inventoryCurrent });
  });
  function refreshOnFocus() {
    if (combinedSource && !disposed && !host.ownerDocument.hidden) { void checkCombined(combinedSource); return; }
    if (!disposed && !host.ownerDocument.hidden && boundary.current().threadId) {
      const read = native ? session.refreshLatest({ refreshShow: true }) : session.refreshFiling();
      void read.then(() => { void summarySession.load(); void refreshQuestions(); }).catch(() => {});
    }
  }
  function visibilityChanged() {
    if (!host.ownerDocument.hidden) listChanged();
    refreshOnFocus();
  }
  // While older pages are on their way, a reader who moves is left where they are.
  const moves = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
  const moved = event => { if (event.target.closest?.('.threads-history')) pendingAnchor = null; };
  for (const type of moves) host.addEventListener(type, moved, { capture: true, passive: true });
  host.ownerDocument.addEventListener('visibilitychange', visibilityChanged);
  host.ownerDocument.defaultView?.addEventListener('focus', refreshOnFocus);
  if (session.hasCachedList()) refresh(session.snapshot());
  const openedCachedThread = initialThreadId && session.hasCachedPage(initialThreadId);
  if (openedCachedThread) {
    refresh({ ...session.snapshot(), selected: initialThreadId });
    view.open(initialThreadId);
  }
  await loadList();
  // A list without an answer does not hold up the thread. It is read by itself, again and again.
  const { error, listWaiting } = session.snapshot();
  if (!disposed && initialThreadId && !openedCachedThread && !boundary.current().threadId && (!error || listWaiting)) {
    refresh({ ...session.snapshot(), selected: initialThreadId, error: '' });
    view.open(initialThreadId);
  }
  if (!initialThreadId) { scheduleBrowse(); void unused.catchUp(); }
  void opening.restore().then(() => { if (boundary.current().threadId) refresh(session.snapshot()); });
  function setNativePosition(id, position) {
    if (!disposed && id && position) pendingAnchor = { id, position };
  }
  return { refreshReview, listChanged, setNativePosition, invalidateFiling: id => session.invalidateFiling(id), rememberPosition: () => view.rememberHistoryPosition(), destroy() {
    if (disposed) return; view.rememberHistoryPosition(); disposed = true; replace.destroy(); unwatchUnsent?.(); unsubscribeQuestions(); unsubscribeInventory(); stopRefresh(); markers.clear(); opening.dispose(); boundary.invalidate();
    for (const type of moves) host.removeEventListener(type, moved, true);
    host.ownerDocument.removeEventListener('visibilitychange', visibilityChanged);
    host.ownerDocument.defaultView?.removeEventListener('focus', refreshOnFocus);
    session.destroy();
    clearSummary();
    const cleanup = view.destroy();
    return Promise.resolve(cleanup).catch(() => {}).then(() => draftQueue.close(chatDraft?.claim.settled())).then(() => unused.leave()).finally(() => store.close());
  } };
}
module.exports = { isFinishedThread, mountThreadPanel };
