'use strict';
// What a thread shows in each painted frame while it opens. Places and heights exist only in a real browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const { CHAT, RECORD, FULL, parts, withMessages, openings } = require('./fixtures/thread_opening');

test('a thread opens complete', async t => {
  const open = await openings(t);

  for (const title of [CHAT, RECORD]) await t.test(title + ' opens in one step and opens again as it was', async t => {
    const other = title === CHAT ? RECORD : CHAT, view = await open(t);
    await view.choose(title);
    const first = await view.frames(title), messages = withMessages(first.frames);
    assert.deepEqual(parts(messages[0]), FULL[title], 'the first messages bring everything');
    assert.deepEqual(messages.map(frame => [frame.anchorY, frame.bottom]), [[messages[0].anchorY, 0]], 'and nothing moves after that');
    assert.equal(first.reads.filter(read => read.name === 'thread details').length, 1, 'the details are read once');
    await view.choose(other); await view.frames(other);
    await view.choose(title);
    const again = await view.frames(title);
    assert.deepEqual(parts(again.frames[0]), FULL[title], 'the first frame is complete');
    assert.equal(again.frames[0].box || title === RECORD, true, 'the box of the chat takes words at once');
    assert.deepEqual([...new Set(again.frames.map(frame => `${frame.anchorY} ${frame.bottom}`))], [`${messages[0].anchorY} 0`], 'the reader at the end is never moved');
    assert.equal(again.reads.filter(read => read.name === 'thread details').length, 1);
    assert.deepEqual(view.errors, []);
  });

  for (const [title, late] of [[CHAT, 'objective, decisions, checks'], [RECORD, 'one question']])
    await t.test('messages do not wait long for ' + late, async t => {
      const view = await open(t);
      await view.choose(title, { [late]: 80 });
      const { frames } = await view.frames(title), messages = withMessages(frames);
      assert.notDeepEqual(parts(messages[0]), FULL[title]);
      assert.ok(messages[0].at < 1000 + frames[0].at + 1000, 'the messages came first');
      assert.deepEqual(parts(messages.at(-1)), FULL[title]);
      assert.deepEqual(messages.map(frame => frame.bottom).filter(Boolean), [], 'the end stays in view when the rest arrives');
    });

  for (const gone of [{ lead_qualifies: false }, { chat: null }]) await t.test('a thread without its agent opens with its messages: ' + JSON.stringify(gone), async t => {
    const view = await open(t);
    await view.page.evaluate(gone => { const show = window.cc.threadShow; window.cc.threadShow = async (...args) => ({ ...await show(...args), ...gone }); }, gone);
    await view.choose(CHAT);
    await view.page.waitForFunction(() => window.proof.marks.at(-1)?.rows === 30, null, { timeout: 5000 });
    await view.page.waitForTimeout(300);
    assert.deepEqual(parts(await view.shown()), [30, 0, 3, 1]);
  });

  for (const width of [1280, 390]) await t.test('the message box has its room before it can take words, ' + width + ' px', async t => {
    const view = await open(t, width);
    await view.choose(RECORD, { account: 10 });
    await view.box().waitFor();
    const { frames } = await view.frames(RECORD), messages = withMessages(frames);
    assert.deepEqual([messages[0].box, messages.at(-1).box], [false, true], 'the messages do not wait for the box');
    assert.deepEqual([...new Set(messages.map(frame => `${frame.anchorY} ${frame.bottom}`))], [`${messages[0].anchorY} 0`], 'and do not move when it comes');
    assert.equal(await view.page.locator('.threads-compose:visible').count(), 1, 'one box is left');
    assert.deepEqual(view.errors, []);
  });

  await t.test('Reply takes no room of its own in the line of a thread', async t => {
    const { page } = await open(t);
    const heights = await page.evaluate(() => {
      const label = { id: 'thr-a', title: 'Report for spring', mark: 'M2 2h4', hue: 'blue' }, host = document.createElement('div');
      host.className = 'thread'; document.body.append(host);
      return [[null, false], [{ text: 'An earlier message', sourceKey: 'k' }, false], [null, true], [{ text: 'An earlier message', sourceKey: 'k' }, true]].map(([quote, handover]) =>
        [false, true].map(writable => {
          host.innerHTML = window.PentacleChatView.renderAssistantThreadReply({ ...label, writable }, quote, 'Done.', 'message', handover);
          return host.firstElementChild.getBoundingClientRect().height;
        }));
    });
    for (const [without, withReply] of heights) { assert.ok(without > 0); assert.equal(withReply, without); }
  });
});
