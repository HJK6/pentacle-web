'use strict';

// The comments of one design review, as its panel and bar show them. No page, no daemon: Design uses it
// first, and a report or dashboard surface that pins comments to places can use it too.
//
// A comment is a daemon row (docs/typed_question_cards.md § Design review comments): a pin is `block_id`
// `pin-<n>` with `anchor` {v, view_id, x, y}; the whole design is `section_id` `design`, `block_id` `whole`.
// Groups are pins in number order, then the whole design. The number comes from the pin's id, never from
// the order comments arrive in, so every client shows the same numbers.

const WHOLE = 'whole';

function pinNumber(blockId) {
  const match = /^pin-([1-9][0-9]{0,2})$/.exec(typeof blockId === 'string' ? blockId : '');
  return match ? Number(match[1]) : null;
}

const isWhole = comment => comment?.section_id === 'design' && comment.block_id === WHOLE;
const finite = value => typeof value === 'number' && Number.isFinite(value);

// `drawable(view_id)` says whether this client can draw that screen; a pin on any other is unanchored and
// keeps its saved screen title.
function groupComments(comments, drawable = () => true) {
  const pins = new Map();
  let whole = null;
  for (const comment of Array.isArray(comments) ? comments : []) {
    if (isWhole(comment)) {
      whole ||= { key: WHOLE, kind: 'whole', number: null, comments: [] };
      whole.comments.push(comment);
      continue;
    }
    const number = pinNumber(comment?.block_id);
    if (number === null) continue;
    let group = pins.get(number);
    if (!group) {
      const anchor = comment.anchor && typeof comment.anchor === 'object' ? comment.anchor : {};
      const view = typeof anchor.view_id === 'string' ? anchor.view_id : comment.section_id;
      group = {
        key: comment.block_id, kind: 'pin', number, view_id: view, x: anchor.x, y: anchor.y,
        title: comment.excerpt || '',
        anchored: !!view && finite(anchor.x) && finite(anchor.y) && drawable(view),
        comments: [],
      };
      pins.set(number, group);
    }
    group.comments.push(comment);
  }
  const ordered = [...pins.values()].sort((a, b) => a.number - b.number);
  return whole ? [...ordered, whole] : ordered;
}

const total = groups => groups.reduce((sum, group) => sum + group.comments.length, 0);

// The bar's line in Comment mode, such as "4 pins · Whole design"; empty without comments.
function statusLine(groups) {
  const pins = groups.filter(group => group.kind === 'pin').length;
  return [
    pins ? pins + (pins === 1 ? ' pin' : ' pins') : '',
    groups.some(group => group.kind === 'whole') ? 'Whole design' : '',
  ].filter(Boolean).join(' · ');
}

// The answer Send feedback gives: the daemon replaces the number with the count it stores.
const feedbackText = count => count + (count === 1 ? ' comment' : ' comments');

// One draft for the whole panel. A non-empty draft or an edit in progress blocks every other action.
function createDraft() {
  let text = '', editing = null;
  return {
    get text() { return text; },
    get editing() { return editing; },
    set(value) { text = String(value ?? ''); },
    edit(comment) { editing = comment; text = comment?.body ?? ''; },
    clear() { text = ''; editing = null; },
    blocks: () => !!text.trim() || !!editing,
    placeholder: hasComments => editing ? 'Edit comment' : hasComments ? 'Add another comment' : 'Add a comment',
  };
}

module.exports = { WHOLE, createDraft, feedbackText, groupComments, isWhole, pinNumber, statusLine, total };
