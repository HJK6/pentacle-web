'use strict';
// What a thread keeps when it opens again: the reading place, a draft, words being typed, and nothing after a refusal.
const test = require('node:test');
const assert = require('node:assert/strict');
const { CHAT, RECORD, parts, openings } = require('./fixtures/thread_opening');

test('a thread opened again keeps its place and its words', async t => {
  const open = await openings(t);

  await t.test('a reader further up comes back to the same place', async t => {
    const view = await open(t), places = {};
    for (const title of [CHAT, RECORD]) {
      await view.choose(title); await view.frames(title);
      await view.scroller().hover(); await view.page.mouse.wheel(0, -700); await view.page.waitForTimeout(300);
      places[title] = await view.shown();
      assert.ok(places[title].bottom > 300);
    }
    for (const title of [CHAT, RECORD]) {
      await view.choose(title);
      const { frames } = await view.frames(title), place = places[title].anchorY;
      assert.ok(frames.every(frame => Math.abs(frame.anchorY - place) <= 1), JSON.stringify([place, frames.map(frame => frame.anchorY)]));
    }
  });

  await t.test('a long draft stands at its full height when its thread opens again', async t => {
    const view = await open(t), height = () => view.box().evaluate(node => node.getBoundingClientRect().height);
    await view.choose(RECORD); await view.frames(RECORD); await view.box().waitFor();
    await view.box().fill('One\nTwo\nThree\nFour'); await view.page.waitForTimeout(400);
    const before = await height(); assert.ok(before > 60);
    await view.choose(CHAT); await view.frames(CHAT);
    await view.choose(RECORD); await view.frames(RECORD); await view.box().waitFor();
    assert.equal(await view.box().inputValue(), 'One\nTwo\nThree\nFour');
    assert.equal(await height(), before);
  });

  await t.test('a refusal empties a thread that stood complete', async t => {
    const view = await open(t);
    for (const title of [CHAT, RECORD]) { await view.choose(title); await view.frames(title); }
    for (const title of [CHAT, RECORD]) {
      await view.choose(title, { 'thread details': 'refused' });
      const { frames } = await view.frames(title), last = frames.at(-1);
      assert.deepEqual([...parts(last), last.box], [0, 0, 0, 0, false]);
      assert.doesNotMatch(await view.page.locator('#app').innerText(), /Original idea|Note 28|Send it today|second draft/);
    }
  });

  await t.test('words typed while the thread is still confirmed stay in the box', async t => {
    const view = await open(t);
    await view.choose(CHAT); await view.frames(CHAT);
    await view.box().fill('First words');
    await view.choose(RECORD); await view.frames(RECORD);
    await view.choose(CHAT, { 'thread details': 16 });
    await view.box().press('End'); await view.box().pressSequentially(' and more', { delay: 30 });
    await view.frames(CHAT);
    assert.equal(await view.box().inputValue(), 'First words and more');
    await view.choose(RECORD); await view.frames(RECORD); await view.choose(CHAT); await view.frames(CHAT);
    assert.equal(await view.box().inputValue(), 'First words and more');
  });
});
