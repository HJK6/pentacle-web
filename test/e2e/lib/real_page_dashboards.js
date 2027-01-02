'use strict';

// Catalog dashboards on the current app at /, against the real web host and fixture
// daemon: what only a browser and a real host can show. Menu, refusal, version and
// draft behaviour are covered in test/next_dashboard_menu.test.js.

const crypto = require('node:crypto');
const { visit, openChat, field } = require('./real_page');

const json = JSON.stringify;
const card = '.card.hosted-dashboard';
const rows = "[...document.querySelectorAll('.popover:not([hidden]) .dashboard-choice')].map(row => row.textContent)";
const RETRY = 'Try again';
const integrity = hash => `sha256-${Buffer.from(hash, 'hex').toString('base64')}`;

function steps(ctx) {
  const { session, timeoutMs } = ctx;
  const wait = (expression, label) => session.waitFor(expression, { timeoutMs, label });
  const openMenu = async () => {
    if (!await session.eval("!!document.querySelector('.popover:not([hidden]) .dashboard-choice')")) {
      await session.click('.rail-button[aria-label="Dashboards"]');
    }
    await wait("!!document.querySelector('.popover:not([hidden]) .dashboard-choice')", 'the dashboard menu');
  };
  const choose = async name => {
    await openMenu();
    await wait(`${rows}.includes(${json(name)})`, name + ' in the menu');
    await session.eval(`[...document.querySelectorAll('.popover:not([hidden]) .dashboard-choice')].find(row => row.textContent === ${json(name)}).click()`);
  };
  const close = async () => {
    await session.click(`${card} .hosted-head [aria-label="Close dashboard"]`);
    await wait(`document.querySelector('${card}').hidden`, 'the board closed');
  };
  return { wait, openMenu, choose, close };
}

// Catalog versions, SRI refusal, a refused and a removed catalog.
async function realPageDashboardCatalog(ctx) {
  const { session, report, catalog, fixture } = ctx;
  if (!catalog) { report.note('no hermetic profile: skipping catalog dashboards'); return; }
  const { wait, openMenu, choose, close } = steps(ctx);
  const [first, second] = catalog.fixture.versions;
  const published = JSON.parse(first.assetBody);
  const fetched = url => session.eval(`fetch(${json(url)}, { cache: 'no-store' }).then(async r => ({ status: r.status, text: r.status === 200 ? await r.text() : '' }))`);
  const version = () => session.eval(`document.querySelector('${card} [data-example-board-version]')?.dataset.exampleBoardVersion || null`);
  // The menu starts a reread; reopen the board until the page has the published version.
  const openVersion = async wanted => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await choose('Example Board');
      await wait(`!!document.querySelector('${card} [data-example-board-version]')`, 'the example board');
      if (await version() === wanted) return true;
      await close();
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return false;
  };
  try {
    catalog.publish(0);
    await catalog.configure(true);
    await visit(ctx);
    await openChat(ctx, fixture.streamId);
    await session.eval(`(() => { const input = document.querySelector(${json(field('chat'))}); input.value = 'unsent catalog round-trip';
      input.dispatchEvent(new Event('input', { bubbles: true })); window.__catalogInput = input; })()`);

    await openMenu();
    await wait(`${rows}.includes('Example Board')`, 'the catalog');
    const listed = await session.eval(rows);
    report.ok('the menu lists Design, Atrium and the catalog boards this web can host, in catalog order',
      json(listed) === json(['Design', 'Atrium', 'Example Board', 'Example Broken', 'Example Hosted']), { listed });

    const shown = await openVersion(first.version);
    const text = await session.eval(`document.querySelector('${card}').textContent`);
    const tags = await session.eval("[...document.querySelectorAll('script[src^=\"/dashboards/private/\"], link[href^=\"/dashboards/private/\"]')].map(tag => [tag.getAttribute('src') || tag.getAttribute('href'), tag.getAttribute('integrity'), tag.getAttribute('crossorigin')])");
    const entry = published.boards.find(board => board.id === 'example-board');
    const expected = [...published.libs, { path: entry.web.css, sha256: entry.web.css_sha256 }, { path: entry.web.script, sha256: entry.web.sha256 }]
      .map(file => [`/dashboards/private/${first.version}/${file.path}`, integrity(file.sha256), 'anonymous']);
    report.ok('the board runs version N from version-pinned files with SRI', shown && text.includes(`lib ${first.version}`)
      && expected.every(want => tags.some(tag => json(tag) === json(want))), { tags, text });
    report.ok('an unlisted path is 404', (await fetched(`/dashboards/private/${first.version}/catalog.json`)).status === 404);
    await close();

    await choose('Example Broken');
    await wait(`!!document.querySelector('${card} [data-testid="dashboard-board-error"]')`, 'the broken board card');
    const served = await fetched(`/dashboards/private/${first.version}/web/example-broken.js`);
    const broken = published.boards.find(board => board.id === 'example-broken');
    report.ok('the browser refuses HTTP 200 bytes that differ from the published hash', served.status === 200
      && crypto.createHash('sha256').update(served.text).digest('hex') !== broken.web.sha256
      && await session.eval(`window.exampleBrokenLoaded !== true && document.querySelector('${card} [data-testid="dashboard-board-error"]').textContent.startsWith('Board failed to load:')`));
    await close();

    await choose('Example Hosted');
    await wait(`document.querySelector('${card} [data-modeler-state]')?.dataset.modelerState === 'unavailable'`, 'the refused hosted view');
    report.ok('a loopback host of unknown auth mode frames no hosted view', await session.eval(`!document.querySelector('${card} iframe')`));
    await close();

    await session.eval("window.__catalogDocument = true");
    catalog.install(1);
    catalog.publish(1);
    report.ok('a published N+1 runs when reopened, with no reload', await openVersion(second.version) && await session.eval('window.__catalogDocument === true'));
    report.ok('N files stay served alongside N+1', (await fetched(`/dashboards/private/${first.version}/web/example-board.js`)).text.includes(first.version));
    await close();
    catalog.publish(0);
    report.ok('a rolled-back catalog runs N again, still with no reload', await openVersion(first.version)
      && await session.eval('window.__catalogDocument === true'));
    await close();

    for (const [name, refuse] of [
      ['a host API above this web', () => catalog.publishBody(json({ ...published, requires: { host_api: 3 } }))],
      ['a malformed catalog', () => catalog.corrupt('{"schema_version": 1, "boards": [')],
      ['a removed catalog', () => catalog.remove()],
    ]) {
      catalog.publish(0);
      report.ok(`before ${name} the board opens`, await openVersion(first.version));
      refuse();
      await openMenu();
      await wait(`${rows}.includes(${json(RETRY)})`, name);
      report.ok(`${name} leaves no board of the old catalog`, json(await session.eval(rows)) === json(['Design', 'Atrium', RETRY])
        && await session.eval(`document.querySelector('${card}').hidden`), await session.eval(rows));
      await session.click('.rail-button[aria-label="Dashboards"]');
    }
    report.ok('the chat and its draft are as they were', await session.eval(`window.__catalogInput.isConnected
      && document.querySelector(${json(field('chat'))}) === window.__catalogInput && window.__catalogInput.value === 'unsent catalog round-trip'`));
  } finally {
    try { catalog.remove(); } catch {}
    await catalog.configure(false);
    await visit(ctx);
  }
}

// A hosted view framed in identity mode is sent nothing of this app's.
async function realPageHostedViewerCredentials(ctx) {
  const { session, report, fixture, configureModeler, runtime } = ctx;
  if (!fixture) { report.note('no hermetic profile: skipping hosted viewer'); return; }
  const { wait, choose, close } = steps(ctx);
  try {
    // Identity mode comes from the host behind the fixture's trusted proxy, which serves the page itself.
    await session.eval('window.__previousDocument = true');
    await configureModeler(true, '/');
    await wait("!window.__previousDocument && !!window.cc && !!document.querySelector('.next-app')", 'the current app behind the proxy');
    await wait('window.cc.getChatStreamState().then(s => s.connected === true)', 'connected');
    await openChat(ctx, fixture.streamId);
    const before = runtime.modelerFixture.requests.length;
    await choose('3D Modeler');
    await wait(`document.querySelector('${card} [data-modeler-state]')?.dataset.modelerState === 'loaded'`, 'the hosted view');
    const requests = runtime.modelerFixture.requests.slice(before);
    report.ok('the hosted viewer receives no cookie, authorization, identity header or referrer',
      requests.length > 0 && requests.every(request => Object.values(request).every(present => !present)), requests);
    await close();
    report.ok('closing it leaves the chat and no frame', await session.eval(`!document.querySelector('[data-pane=chat]').hidden && !document.querySelector('${card} iframe')`));
  } finally {
    await configureModeler(null);
    await visit(ctx);
  }
}

module.exports = { realPageDashboardCatalog, realPageHostedViewerCredentials };
