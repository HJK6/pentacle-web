'use strict';
// Design and Atrium ship with public Pentacle; every other dashboard
// is private and host-local (docs/dashboards_view.md#packaging-and-access).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
  .filter(file => fs.existsSync(path.join(root, file)));

const REMOVED = [
  'docs/foreclosure_dashboard.md', 'docs/model-library.md',
  'lib/forge_routes.cjs', 'lib/model_drop.schema.json', 'lib/model_library.cjs', 'lib/model_picture.cjs',
  ...['0dte', 'business', 'chat-stream', 'demo', 'foreclosure', 'notifications', 'pentacle-mobile-testing', 'pi-control',
    'scraper-bot', 'specs', 'ui-review'].map(id => `renderer/dashboards/${id}.js`),
  'renderer/next/composer.css', 'renderer/next/composer_audio.js', 'renderer/next/composer_model.js',
  'renderer/next/composer_viewer.js', 'renderer/next/foreclosure_viewer.js', 'renderer/next/forge-embed-entry.js',
  'renderer/next/forge-embed.html', 'renderer/next/forge_catalog.js', 'renderer/next/forge_details.js',
  'renderer/next/forge_label.js', 'renderer/next/forge_location.js', 'renderer/next/forge_model.js',
  'renderer/next/forge_viewer.js', 'renderer/next/model_viewer.js', 'renderer/specs_dashboard_state.js',
  'scripts/model-library.cjs', 'server/foreclosure_dashboard.js', 'server/forge_entitlement.js', 'server/melody.js',
  'server/models.js', 'main/foreclosure_envelope.js', 'tools/notifications_dashboard_harness.js',
  'test/e2e/lib/model_library_fixture.cjs', 'test/e2e/lib/model_library_fixture_host.cjs',
  'test/e2e/lib/model_library_scenario.cjs', 'test/e2e/lib/next_forge_scenarios.cjs', 'test/fixtures/model_library.cjs',
  'vendor/dashboard-library', 'renderer/designs.html', 'renderer/designs_entry.js',
  'docs/specs_dashboard.md', 'docs/lead_lock_dashboard.md', 'renderer/docs/pi_control.md',
  ...['notifications_board', 'notifications_run_command', 'specs_board', 'ui_review_board', 'zdte_board']
    .map(name => `test/e2e/scenarios/${name}.js`),
];

// Word-bounded identifiers of the personal dashboards. Bare "composer" and "forge"
// are not matched: the chat composer and "forged" access tests are generic.
const IDENTIFIERS = ['createComposerViewer', 'createForgeViewer', 'createForeclosureViewer', 'composer_viewer',
  'forge_entitlement', 'model_library', '/api/melody', '/api/models', '/model-media', 'dashboard:pipeline-stats',
  'PENTACLE_MODEL_LIBRARY_ROOT', 'PENTACLE_MELODY_FEATURED_FILE', 'foreclosureAvailable',
  // Retired classic board channels, bridge methods and the shared board library.
  'dashboard:business-stats', 'dashboard:pentacle-mobile-testing-stats', 'dashboard:set-batch-gate',
  'dashboard:0dte-stats', 'dashboard:0dte-list-traders', 'ui-review:list-artifacts', 'getBusinessPipelineStats',
  'getPentacleMobileTestingStats', 'setBatchGate', 'get0dteStats', 'list0dteTraders', 'listUiReviewArtifacts',
  'getPipelineStats', 'TriforceDashboards', 'PublicDashboardLibrary',
  // Retired classic board ids.
  '0dte', 'zdte', 'foreclosure', 'pentacle-mobile-testing', 'pi-control', 'scraper-bot', 'ui-review'];
// This guard, and the access tests that prove the former routes are refused.
const NAMES_REMOVED = new Set(['test/next_dashboard_packaging.test.js', 'test/private_dashboard_modules.test.js',
  'test/e2e/lib/next_dashboards_design_only_scenario.cjs']);

test('the desktop menu offers Atrium alongside Design without a catalog', () => {
  const { dashboardChoices } = require('../renderer/next/dashboard_choices');
  for (const width of [390, 1440]) {
    assert.deepEqual(dashboardChoices(width, null, { hosted: null }).map(row => row.name), width < 600 ? ['Design'] : ['Design', 'Atrium']);
  }
});

test('no personal dashboard file is in public source', () => {
  const present = REMOVED.filter(file => fs.existsSync(path.join(root, file)));
  assert.deepEqual(present, []);
});

const escape = word => word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const pattern = new RegExp(IDENTIFIERS.map(word => `(?<![\\w-])${escape(word)}(?![\\w-])`).join('|'));
// Generic text that shares a word with a retired id: the public scraper-bot
// project, the cosmic visual baseline directory, a sample spawn brief and the
// title of a sample "send" question card in the typed-card fixture.
const GENERIC_MENTIONS = ['[scraper-bot](https://github.com/HJK6/scraper-bot-public)', '.ui-review/',
  'flaky FL foreclosure scraper', 'Send foreclosure batch to Christian?'];
const findIdentifier = text => pattern.exec(GENERIC_MENTIONS.reduce((rest, mention) => rest.split(mention).join(''), text));

// The unambiguous retired classic board ids ("business", "specs", "demo",
// "notifications" and "chat-stream" are ordinary words in generic code).
const CLASSIC_IDS = ['0dte', 'zdte', 'foreclosure', 'pentacle-mobile-testing', 'pi-control', 'scraper-bot', 'ui-review'];

test('the identifier guard catches every retired classic board id', () => {
  const missed = CLASSIC_IDS.filter(id => !findIdentifier(`registerDashboard({ id: '${id}' });`));
  assert.deepEqual(missed, []);
});

test('no tracked public file names a personal dashboard identifier', () => {
  const hits = [];
  for (const file of tracked) {
    if (NAMES_REMOVED.has(file) || !/\.(c?js|mjs|ts|tsx|py|html|css|json|md|sh)$/.test(file)) continue;
    const match = findIdentifier(fs.readFileSync(path.join(root, file), 'utf8'));
    if (match) hits.push(`${file}: ${match[0]}`);
  }
  assert.deepEqual(hits, []);
});

// Both spec reviews caught deletions of generic code; these must survive with their exports.
test('generic dashboard support survives with its exports', () => {
  const exportsOf = file => Object.keys(require(path.join(root, file)));
  const keeps = {
    'server/operator_viewer.js': ['createOperatorViewer'],
    'server/private_dashboards.js': ['createPrivateDashboardRoute', 'catalogAllowlist', 'ROUTE_PREFIX'],
    'server/private_modules.js': ['createPrivateModules'],
    'renderer/next/composer.js': ['mountComposer'],
    'renderer/next/hosted_dashboards.js': ['createHostedDashboards', 'hostedEntries'],
    'renderer/next/dashboard_home.js': ['dashboardHome'],
    'renderer/next/layout.js': ['createLayoutState', 'show', 'shut', 'toggleFullScreen'],
    'renderer/dashboards/catalog_loader.js': ['createLoader', 'validateCatalog', 'admitHostedUrl', 'errorCard'],
    'renderer/dashboards/modeler-3d.js': ['mount', 'unmount'],
  };
  for (const [file, names] of Object.entries(keeps)) {
    const actual = exportsOf(file);
    for (const name of names) assert.ok(actual.includes(name), `${file} lost ${name}`);
  }
});

const KNOWN_UNRESOLVED = new Set([
  'test/web_gate_chrome_flags.test.js -> ./lib/chrome_launch.cjs',
]);

test('no public file imports a deleted file', () => {
  const sources = tracked.filter(file => /^(renderer|server|lib|main|scripts|test)\//.test(file) || ['main.js', 'preload.js'].includes(file))
    .filter(file => /\.(c?js|html)$/.test(file));
  const unresolved = [];
  for (const file of sources) {
    const text = fs.readFileSync(path.join(root, file), 'utf8'), dir = path.dirname(path.join(root, file));
    const refs = file.endsWith('.html')
      ? [...text.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"#?]+)"/g)].map(m => m[1]).filter(ref => !/^(https?:|data:|\/)/.test(ref))
      : [...text.matchAll(/\brequire\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)].map(m => m[1]);
    for (const ref of refs) {
      const target = path.resolve(dir, ref);
      const found = [target, target + '.js', target + '.cjs', target + '.json', path.join(target, 'index.js')].some(candidate => fs.existsSync(candidate));
      const key = `${file} -> ${ref}`;
      if (!found && !KNOWN_UNRESOLVED.has(key)) unresolved.push(key);
    }
  }
  assert.deepEqual(unresolved, []);
});
