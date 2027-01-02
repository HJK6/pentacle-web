'use strict';

const { icon, make } = require('./question_blocks');
const { WHOLE, groupComments, statusLine, total } = require('./design_comments');
const { GONE, NOT_SAVED, refusals } = require('./design_comment_store');

const COMMENTS_FAILED = 'Comments did not load.';
const PICTURE_FAILED = 'Picture did not load.';

// Comment mode in Design for a set owned by an open review with a proven comment store (the approved mock,
// design-review-comments-web). Preview is today's viewer. Comment shows the current screen's recorded picture;
// a click places a numbered pin there and opens its group in the panel, beside the canvas or, where Design is
// narrow, below it. One draft at a time: a non-empty draft or an edit in progress blocks every other action and
// brings the composer back, and while it saves it cannot change. A draft whose pin, comment or review goes
// away stays readable with a plain line and Cancel. Comments are saved as they are made; the bar sends
// their count.
//
// `handle` is the review's comment store (design_comment_store.js). `drawable(view_id)` says whether the
// set shows that screen, `screenTitle(view_id)` names it, `canvas()` is the current canvas, `below()`
// says whether the panel goes below the picture, `mayComment()` whether Comment may open now (not while the bar's feedback box has words) and `onChange`
// repaints what lies outside the panel: the pins, the bar and the canvas size.
function mountCommentMode({ doc, switchHost, panelHost, handle, drawable, screenTitle, current, canvas, below, onChange, mayComment = () => true }) {
  const { draft } = handle.held;
  let commenting = draft.blocks(), lower = false, active = commenting ? handle.held.active : null, expanded = false, saving = false, focusNext = false;
  // Text that waits for another save after an earlier add turned out to have landed, and the last Delete that failed.
  let unsent = false, undeleted = null;
  // The last add that failed: { ref, body, target, code }, with `code` '' when no reply came. It may have
  // landed, so it is settled under its own client_ref and text before anything newer is sent
  // (docs/typed_question_cards.md § Design review comments).
  let unsettled = commenting ? handle.held.unsettled : null;
  const unsubscribe = handle.subscribe(() => paint());

  // ---- the switch in the board bar
  const toggle = make(doc, 'div', 'design-comment-switch', switchHost);
  toggle.setAttribute('role', 'group');
  toggle.setAttribute('aria-label', 'Mode');
  const preview = button(toggle, 'Preview', 'design-comment-mode', () => { if (!blocked()) setCommenting(false); });
  const comment = button(toggle, 'Comment', 'design-comment-mode', () => setCommenting(true));
  comment.prepend(icon(doc, 'bubble', 15));

  // ---- the panel
  const panel = make(doc, 'aside', 'design-comments', panelHost);
  panel.setAttribute('aria-label', 'Comments');
  const tools = make(doc, 'div', 'design-comments-tools', panel);
  const heading = make(doc, 'div', 'design-comments-heading', tools);
  make(doc, 'strong', '', heading, 'Comments');
  const countBadge = make(doc, 'span', 'design-comments-count', heading);
  const viewAll = button(tools, 'View all', 'design-comments-text', () => {
    if (blocked()) return;
    expanded = !expanded;
    paint();
  });
  const whole = button(tools, 'Whole design', 'design-comments-text design-comments-whole', () => select({ kind: WHOLE }, true));
  whole.prepend(icon(doc, 'bubble', 14));
  const list = make(doc, 'div', 'design-comments-list', panel);
  const error = make(doc, 'p', 'design-comments-error', panel);
  error.setAttribute('role', 'alert');
  const errorText = make(doc, 'span', '', error);
  const errorRetry = button(error, 'Try again', 'design-comments-text', () => retry?.());
  let retry = null;

  function button(parent, text, className, activate) {
    const control = make(doc, 'button', className, parent, text);
    control.type = 'button';
    control.addEventListener('click', activate);
    return control;
  }

  const groups = () => groupComments(handle.comments(), drawable);
  const keyOf = target => target?.kind === 'pin' ? target.key : target?.kind === WHOLE ? WHOLE : target?.kind === 'new' ? 'new' : null;
  const groupOf = (target, all = groups()) => all.find(group => group.key === keyOf(target)) ?? null;

  function field() { return list.querySelector('.design-comments-field'); }

  // A draft or an edit holds the reader on it: the composer gets the focus back and nothing else happens.
  // Every way out of the board asks this first (design_viewer.js).
  function blocked() {
    if (!commenting || !draft.blocks()) return false;
    const box = field();
    box?.focus({ preventScroll: true });
    box?.scrollIntoView?.({ block: 'nearest' });
    return true;
  }

  function setCommenting(on) {
    if (commenting === on || (on && !mayComment())) return;
    commenting = on;
    if (!on) { forget(); if (active?.kind === 'new') active = null; }
    paint();
  }

  // Selecting a group goes to its screen; a group with no comments yet focuses its composer.
  function select(target, focus = false) {
    if (blocked() || !handle.ready() || (!commenting && !mayComment())) return;
    commenting = true;
    active = target;
    expanded = false;
    forget();
    handle.clearError();
    const group = groupOf(target);
    const view = target.kind === 'new' ? target.view_id : group?.anchored ? group.view_id : null;
    if (view && view !== current()) canvas()?.selectScreen(view);
    focusNext = focus || !group;
    paint();
  }

  function place(view, x, y) {
    if (blocked()) return;
    select({ kind: 'new', view_id: view, x, y }, true);
  }

  const newRef = () => doc.defaultView?.crypto?.randomUUID?.() || 'web-' + Date.now().toString(36) + Math.random().toString(36).slice(2);

  function add(target, body, ref) {
    if (target.kind === 'new') return handle.addPin({ v: 1, view_id: target.view_id, x: target.x, y: target.y }, body, ref);
    return target.kind === WHOLE ? handle.addWhole(body, ref) : handle.addTo(target.key, body, ref);
  }

  // A new pin once saved is its group; a replayed one deleted since leaves its place for a new pin.
  function landed(comment, listed = false) {
    const pin = { kind: 'pin', key: comment.block_id };
    if (active?.kind === 'new' && (!listed || groupOf(pin))) active = pin;
  }

  function forget() {
    draft.clear();
    unsettled = undeleted = null;
    unsent = false;
  }

  // The draft is frozen while it saves; a failed save keeps it and says so. The same text tried again is
  // the same add under the same client_ref. Other text waits for the earlier add to be settled, unless the
  // daemon refused that one, since a lost reply may hide an add that landed.
  async function save() {
    const body = draft.text.trim();
    if (!body || saving || !active || !handle.ready() || orphan()) return;
    saving = true;
    unsent = false;
    paint();
    try {
      const editing = draft.editing;
      if (unsettled && !editing && unsettled.body !== body) {
        const earlier = unsettled;
        unsettled = null;
        if (!earlier.code) {
          const settled = await add(earlier.target, earlier.body, earlier.ref);
          if (settled.comment) {
            landed(settled.comment, true);
            // The reply names only what was first sent: the newer text stays a draft for a save of its own.
            unsent = true;
            return;
          }
          if (!settled.code) { unsettled = earlier; return; }
        }
      }
      const target = active, ref = editing ? null : unsettled?.ref ?? newRef();
      const saved = editing ? await handle.edit(editing.comment_id, body) : await add(target, body, ref);
      if (saved.comment) {
        draft.clear();
        unsettled = null;
        landed(saved.comment);
      } else if (!editing) unsettled = { ref, body, target, code: saved.code };
    } finally {
      saving = false;
      focusNext = true;
      paint();
    }
  }

  function cancel() {
    if (saving) return;
    forget();
    if (active?.kind === 'new' || !groupOf(active)) active = null;
    focusNext = false;
    paint();
  }

  // A draft whose place is gone: its pin, the comment it edits, or the review's comments altogether.
  function orphan() {
    if (!draft.blocks()) return '';
    if (!handle.ready()) {
      return handle.state() === 'ready' && !handle.open() ? refusals.design_review_closed : COMMENTS_FAILED;
    }
    if (draft.editing && !handle.comments().some(note => note.comment_id === draft.editing.comment_id)) {
      return GONE;
    }
    if (active?.kind === 'pin' && !groupOf(active)) return refusals.design_pin_gone;
    return '';
  }

  // Readable and copyable, never sent; Cancel lets it go.
  function renderOrphan(line) {
    const section = make(doc, 'section', 'design-comments-group is-selected design-comments-orphan', list);
    const said = make(doc, 'p', 'design-comments-orphan-line', section, line);
    if (line === COMMENTS_FAILED) button(said, 'Try again', 'design-comments-text', () => { void handle.reload(); });
    const row = make(doc, 'div', 'design-comments-box', section);
    const box = make(doc, 'textarea', 'design-comments-field', row);
    box.readOnly = true;
    box.value = draft.text;
    box.setAttribute('aria-label', 'Your text');
    const back = button(section, 'Cancel', 'design-comments-text design-comments-cancel', cancel);
    back.disabled = saving;
    if (focusNext) { focusNext = false; box.focus({ preventScroll: true }); }
  }

  async function remove(target) {
    if (blocked()) return;
    const removed = await handle.remove(target.comment_id);
    undeleted = !removed.comment && handle.error() === NOT_SAVED ? target : null;
    if (!groupOf(active)) active = null;
    paint();
  }

  function composer(parent, hasComments) {
    const row = make(doc, 'div', 'design-comments-box', parent);
    const box = make(doc, 'textarea', 'design-comments-field', row);
    box.rows = 1;
    box.placeholder = draft.placeholder(hasComments);
    box.setAttribute('aria-label', box.placeholder);
    box.value = draft.text;
    box.disabled = !handle.open();
    box.readOnly = saving;
    const send = button(row, '', 'design-comments-send', () => { void save(); });
    send.append(icon(doc, draft.editing ? 'ok' : 'up', 16));
    send.setAttribute('aria-label', draft.editing ? 'Save comment' : 'Add comment');
    const back = button(parent, 'Cancel', 'design-comments-text design-comments-cancel', cancel);
    const sync = () => {
      send.hidden = !draft.text.trim();
      send.disabled = saving;
      back.hidden = !draft.editing && !draft.text && hasComments;
      back.disabled = saving;
      box.style.height = 'auto';
      box.style.height = Math.min(110, box.scrollHeight) + 'px';
    };
    box.addEventListener('input', () => {
      if (saving) { box.value = draft.text; return; }
      const was = draft.blocks();
      draft.set(box.value);
      unsent = false;
      sync();
      // The bar hides while a draft exists and comes back without one.
      if (was !== draft.blocks()) onChange();
    });
    box.addEventListener('keydown', event => {
      if (saving && (event.key === 'Enter' || event.key === 'Escape')) { event.preventDefault(); event.stopPropagation(); }
      else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void save(); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); }
    });
    sync();
    return box;
  }

  function renderGroup(group, selected) {
    const section = make(doc, 'section', 'design-comments-group' + (selected ? ' is-selected' : ''), list);
    section.dataset.key = group.key;
    const head = button(section, '', 'design-comments-head', () => select(group.target, false));
    if (group.kind === WHOLE) head.append(icon(doc, 'bubble', 16));
    else make(doc, 'span', 'design-comments-number', head, group.number ? String(group.number) : '+');
    make(doc, 'span', 'design-comments-name', head, group.name);
    if (group.where !== undefined) make(doc, 'small', '', head, group.where);
    for (const note of group.comments) {
      const item = make(doc, 'div', 'design-comments-note', section, note.body);
      item.addEventListener('click', () => select(group.target, false));
      if (!selected) continue;
      const actions = make(doc, 'div', 'design-comments-actions', item);
      actions.addEventListener('click', event => event.stopPropagation());
      button(actions, 'Edit', 'design-comments-text', () => {
        if (blocked()) return;
        draft.edit(note);
        focusNext = true;
        paint();
      });
      button(actions, 'Delete', 'design-comments-text', () => { void remove(note); });
    }
    // An unanchored pin takes no new comments; its comments can still be edited.
    if (selected && (group.anchored !== false || draft.editing)) {
      const box = composer(section, group.comments.length > 0);
      if (focusNext) { focusNext = false; box.focus({ preventScroll: true }); }
    }
  }

  function shownGroups() {
    const all = groups();
    const rows = all.map(group => ({
      ...group,
      target: group.kind === WHOLE ? { kind: WHOLE } : { kind: 'pin', key: group.key },
      name: group.kind === WHOLE ? 'Whole design' : 'Pin ' + group.number,
      where: group.kind === WHOLE ? undefined : group.anchored ? screenTitle(group.view_id) || group.title
        : ['Unanchored', group.title || screenTitle(group.view_id)].filter(Boolean).join(' · '),
    }));
    if (active?.kind === 'new') {
      rows.push({ key: 'new', kind: 'new', number: null, anchored: true, comments: [], target: active,
        name: 'New pin', where: screenTitle(active.view_id) });
    } else if (active?.kind === WHOLE && !all.some(group => group.kind === WHOLE)) {
      rows.push({ key: WHOLE, kind: WHOLE, comments: [], target: active, name: 'Whole design' });
    }
    return { all, rows };
  }

  // One line under the list: what was not saved, or a picture that did not load, with Try again where that helps.
  function paintError() {
    if (!commenting || orphan()) { error.hidden = true; return; }
    const view = current(), picture = view && canvas()?.picture(view);
    let message = handle.error();
    retry = null;
    if (!message && unsent) message = NOT_SAVED;
    if (message === NOT_SAVED) retry = undeleted ? () => { void remove(undeleted); } : draft.blocks() ? () => { void save(); } : null;
    if (!message && !handle.open()) message = 'Review closed.';
    if (!message && ['failed', 'missing'].includes(picture)) {
      message = PICTURE_FAILED;
      if (picture === 'failed') retry = () => { canvas()?.retryPicture(current()); paintError(); };
    }
    if (errorText.textContent !== message) errorText.textContent = message;
    errorRetry.hidden = !retry;
    error.hidden = !message;
  }

  function paint() {
    const ready = handle.ready();
    toggle.hidden = !ready;
    // Without a current proof Comment mode leaves, except to keep a draft readable until it is let go.
    if (!ready && !draft.blocks()) commenting = false;
    preview.setAttribute('aria-pressed', String(!commenting));
    comment.setAttribute('aria-pressed', String(commenting));
    panel.hidden = !commenting;
    panelHost.classList.toggle('is-commenting', commenting);
    lower = below();
    panelHost.classList.toggle('is-below-comments', commenting && lower);
    if (commenting) {
      const { all, rows } = shownGroups();
      const lost = orphan();
      if (!lost && active && !rows.some(row => row.key === keyOf(active))) active = null;
      const hadFocus = doc.activeElement === field();
      const selectedRow = rows.find(row => row.key === keyOf(active));
      // Below the picture, nothing selected with comments present opens the whole list.
      const open = expanded || (!active && all.length > 0);
      panel.classList.toggle('is-expanded', open);
      panel.classList.toggle('is-tall', !open && (selectedRow?.comments.length ?? 0) >= 2);
      countBadge.textContent = String(total(all));
      viewAll.textContent = expanded ? 'Back' : 'View all';
      viewAll.hidden = !lower || !all.length || (!active && !expanded);
      list.replaceChildren();
      if (lost) renderOrphan(lost);
      else if (!rows.length) make(doc, 'p', 'design-comments-empty', list, 'Click the screen to place a pin.');
      for (const row of rows) renderGroup(row, !lost && row.key === keyOf(active));
      if (hadFocus && !focusNext) field()?.focus({ preventScroll: true });
      paintError();
    }
    onChange();
  }

  return {
    active: () => commenting,
    shown: () => !toggle.hidden,
    // What the canvas draws and asks in Comment mode.
    annotate: {
      active: () => commenting,
      blocked,
      place,
      pick: key => select({ kind: 'pin', key }, false),
      pins(view) {
        const pins = groups().filter(group => group.kind === 'pin' && group.anchored && group.view_id === view)
          .map(group => ({ key: group.key, text: String(group.number), label: 'Pin ' + group.number, x: group.x, y: group.y,
            selected: keyOf(active) === group.key }));
        if (active?.kind === 'new' && active.view_id === view) {
          pins.push({ key: 'new', text: '+', label: 'New pin', x: active.x, y: active.y, selected: true });
        }
        return pins;
      },
    },
    // What the bar shows: the status line and the count it sends, held while a save is in flight.
    summary() {
      const all = groups();
      return { ready: handle.ready(), commenting, total: total(all), status: statusLine(all),
        saving: saving || handle.saving(), drafting: commenting && draft.blocks() };
    },
    // The bar's Give feedback opens the whole design's group.
    openWhole() {
      if (!handle.ready()) return false;
      select({ kind: WHOLE }, true);
      return true;
    },
    paint,
    reload: () => { void handle.reload(); },
    // Design changed its width: only a panel that changes its place is drawn again.
    layout() { if (lower !== below()) paint(); },
    // A recorded picture settled: pins are drawn or listed again.
    pictured: () => paint(),
    // Another screen is the current one: its own picture may have failed.
    moved: () => paintError(),
    destroy() {
      if (draft.blocks()) Object.assign(handle.held, { active, unsettled });
      unsubscribe();
      toggle.remove();
      panel.remove();
      panelHost.classList.remove('is-commenting', 'is-below-comments');
    },
  };
}

module.exports = { mountCommentMode };
