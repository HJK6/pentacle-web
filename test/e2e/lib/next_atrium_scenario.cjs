'use strict';

const F = require('./next_lanes_fixtures');
const H = require('./next_lanes_harness');

// A lane opens beside the card from its room, and closing it leaves Atrium.
async function roomOpensLane(ctx) {
  const { session, report, timeoutMs } = ctx;
  const wait = (expression, label) => session.waitFor(expression, { timeoutMs, label });
  const title = 'Fixture ordinary lane';
  const door = `document.querySelector('.atrium-doors button[aria-label^="${title},"]')`;
  const lanes = [F.makeOrdinaryLane({ laneId: F.ORDINARY_A_ID, title, memberCount: 3 })];
  const hook = await H.enterNext(ctx, 1440);
  try {
    await H.installLaneBridge(ctx, { frame: F.inventoryFrame(lanes), versions: H.laneDetailVersions(lanes) });
    await session.click('.rail [aria-label=Dashboards]');
    await session.eval("[...document.querySelectorAll('.dashboard-choice')].find(b=>b.textContent==='Atrium').click()");
    await wait(`!!${door}`, 'the room of the lane');
    report.ok('only lanes can be selected, not Commons', await session.eval("document.querySelectorAll('.atrium-doors button').length === 1"));
    await session.eval(door + '.click()');
    await wait(`!!document.querySelector('[data-testid="next-lanes-lane"]') && document.querySelector('.lanes-card').textContent.includes(${JSON.stringify(title)})`, 'the lane page');
    report.ok('a room opens its lane and Atrium stays', await session.eval("!document.querySelector('.lanes-card').hidden && !!document.querySelector('.atrium-card canvas')"));
    await session.click('.atrium-card [aria-label="Close dashboard"]');
  } finally {
    await H.cleanupHook(ctx, hook);
    await session.send('Emulation.clearDeviceMetricsOverride');
    await session.send('Page.navigate', { url: ctx.url });
    await wait("document.readyState === 'complete' && !!document.querySelector('.next-app')", 'the page again');
  }
}

async function nextAtrium(ctx) {
  const { session, report, timeoutMs } = ctx;
  const wait = (expression) => session.waitFor(expression, { timeoutMs });
  const click = (selector) => session.eval('document.querySelector(' + JSON.stringify(selector) + ').click()');
  await wait("!!window.cc && !!document.querySelector('.rail [aria-label=Dashboards]')");
  await click('.rail [aria-label=Dashboards]');
  await session.eval("[...document.querySelectorAll('.dashboard-choice')].find(b=>b.textContent==='Atrium').click()");
  await wait(
    "document.querySelector('.atrium-card canvas')?.width===1920 && document.querySelector('.atrium-switch')?.textContent==='Spaceship'",
  );
  await click('.atrium-card .hosted-head .icon-button');
  await wait('!!document.querySelector(\'.atrium-card [title="Leave full screen"]\')');
  const roster = await session.eval("document.querySelector('.atrium-card canvas').getAttribute('aria-label')");
  report.ok('Castle opens in the dashboard with the current roster', !!roster, { roster });
  await click('.atrium-switch');
  await wait("document.querySelector('.atrium-switch')?.textContent==='Castle'");
  report.ok(
    'Spaceship keeps the current roster',
    roster === (await session.eval("document.querySelector('.atrium-card canvas').getAttribute('aria-label')")),
  );
  await click('.atrium-card [aria-label="Close dashboard"]');
  await wait("!document.querySelector('.atrium-card')");
  await click('.rail [aria-label=Dashboards]');
  await session.eval("[...document.querySelectorAll('.dashboard-choice')].find(b=>b.textContent==='Atrium').click()");
  await wait("document.querySelector('.atrium-switch')?.textContent==='Castle'");
  report.ok('Reopening remembers the theme', true);
  await click('.atrium-switch');
  await wait("document.querySelector('.atrium-switch')?.textContent==='Spaceship'");
  await click('.atrium-card [aria-label="Close dashboard"]');
  await roomOpensLane(ctx);
}
module.exports = { nextAtrium };
