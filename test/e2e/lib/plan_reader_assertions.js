'use strict';

// Called after the scenario opens the reader and waits for the plan to render.
async function assertPlanReader(ctx, { title, marker, long = false, wideTable = false, action = 'none' }) {
  const { session, report } = ctx;
  if (![title, marker].every(value => typeof value === 'string' && value.trim())) {
    throw new TypeError('Expected a plan title and a nonblank literal marker');
  }
  if (!['none', 'answer', 'back'].includes(action)) throw new TypeError('Unknown plan action');

  // Serialized into Chromium. Keep text in the page and return only measurements and flags.
  async function inspectReader({ title, marker, long, wideTable }) {
    const roots = document.querySelectorAll('.question-plan-reader');
    const root = roots[0];
    const scrolls = root?.querySelectorAll('.question-plan-reader-scroll');
    const bodies = root?.querySelectorAll('.rv-body');
    const result = { readers: roots.length, scrollers: scrolls?.length, bodies: bodies?.length };
    if (roots.length !== 1 || scrolls.length !== 1 || bodies.length !== 1) return result;
    const scroll = scrolls[0], body = bodies[0];
    const visible = el => el.clientWidth > 0 && el.clientHeight > 0 &&
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const port = scroll.getBoundingClientRect();
    result.open = scroll.contains(body) && [root, scroll, body].every(visible) &&
      port.bottom > 0 && port.top < document.documentElement.clientHeight;
    if (!result.open) return result;
    result.title = root.innerText.includes(title);
    result.marker = body.innerText.includes(marker);

    // DOM scroll metrics are rounded to whole CSS pixels, unlike bounding rectangles.
    const rounding = 1;
    const within = (el, parent) => {
      const box = el.getBoundingClientRect(), frame = parent.getBoundingClientRect();
      return box.left >= frame.left - rounding && box.right <= frame.right + rounding;
    };
    const page = document.documentElement;
    const overflowsX = el => el.scrollWidth > el.clientWidth + rounding;
    result.widths = [page, root, scroll, body].map(el => [el.clientWidth, el.scrollWidth]);
    result.fits = ![page, root, scroll, body].some(overflowsX) &&
      within(root, page) && within(scroll, root) && within(body, scroll);

    const userScroll = mode => ['auto', 'scroll', 'overlay'].includes(mode);
    const scrollsY = el => {
      if (el.scrollHeight <= el.clientHeight + rounding) return false;
      let mode = getComputedStyle(el).overflowY;
      // The viewport can inherit overflow from body, with visible acting as auto.
      if (el === document.scrollingElement && mode === 'visible') {
        mode = getComputedStyle(document.body).overflowY;
        if (mode === 'visible') return true;
      }
      return userScroll(mode);
    };
    result.owner = userScroll(getComputedStyle(scroll).overflowY);
    result.competitors = [root, ...root.querySelectorAll('*')].filter(el => el !== scroll && scrollsY(el)).length;
    for (let el = root.parentElement; el; el = el.parentElement) {
      if (scrollsY(el)) result.competitors++;
    }

    if (wideTable) {
      const tables = [...body.querySelectorAll('table')];
      result.tables = tables.length;
      result.panned = 0;
      result.contained = tables.length > 0 && tables.every(table => {
        if (!visible(table) || !table.querySelector('td')) return false;
        // A table may fit naturally or pan inside its own local scrollport.
        for (let el = table; el !== body; el = el.parentElement) {
          if (!overflowsX(el)) continue;
          const mode = getComputedStyle(el).overflowX;
          if (mode === 'visible') continue;
          if (!userScroll(mode) || !within(el, body)) return false;
          const left = el.scrollLeft;
          el.scrollTo({ left: left ? 0 : el.scrollWidth, behavior: 'instant' });
          const moved = el.scrollLeft !== left;
          el.scrollTo({ left, behavior: 'instant' });
          if (moved) result.panned++;
          return moved;
        }
        return within(table, body);
      });
    }

    if (long && result.owner && !result.competitors) {
      const start = scroll.scrollTop;
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      try {
        scroll.scrollTo({ top: 0, behavior: 'instant' });
        await frame();
        const top = body.getBoundingClientRect().top;
        scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'instant' });
        await frame();
        result.range = scroll.scrollHeight - scroll.clientHeight;
        result.scrolled = scroll.isConnected && body.isConnected && result.range > rounding &&
          Math.abs(result.range - scroll.scrollTop) <= rounding && body.getBoundingClientRect().top < top;
      } finally {
        scroll.scrollTo({ top: start, behavior: 'instant' });
        await frame();
      }
    }
    return result;
  }

  const args = JSON.stringify({ title, marker, long, wideTable });
  const state = await session.eval(`(${inspectReader})(${args})`);
  report.ok('One visible plan reader with its body in one scroller', state.open, state);
  report.ok('Reader shows the title and literal plan text', state.title && state.marker, state);
  report.ok('Reader and plan fit without sideways page or body scroll', state.fits, state);
  report.ok('Only the reader scroller owns vertical scrolling', state.owner && !state.competitors, state);
  if (long) report.ok('Long plan moves to the end inside the reader', state.scrolled, state);
  if (wideTable) report.ok('Plan tables fit or scroll locally without clipping', state.contained, state);
  if (action === 'none') return;

  const clicked = await session.eval(`(() => {
    const roots = document.querySelectorAll('.question-plan-reader');
    if (roots.length !== 1 || !roots[0].innerText.includes(${JSON.stringify(title)}) ||
        !roots[0].querySelector('.rv-body')?.innerText.includes(${JSON.stringify(marker)})) return false;
    const buttons = roots[0].querySelectorAll('button[data-plan-action="${action}"]');
    const button = buttons[0];
    if (buttons.length !== 1 || button.matches(':disabled, [aria-disabled="true"]') ||
        (button.form && button.type !== 'button')) return false;
    const box = button.getBoundingClientRect();
    if (!button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))) return false;
    button.click();
    return true;
  })()`);
  report.ok(`Clicked the reader ${action} button`, clicked);
}

module.exports = { assertPlanReader };
