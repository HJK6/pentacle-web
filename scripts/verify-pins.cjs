'use strict';

// Compare the actual checkout and committed projection. The web build never
// imports from this checkout. CI supplies it separately for verification.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const chat = require('../config/pentacle-chat-core-pin.json');
const daemon = require('../config/pentacle-daemon-pin.json');
const atrium = require('../config/pentacle-atrium-pin.json');
const root = path.resolve(__dirname, '..');
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

function checkout(dir, pin) {
  assert.equal(pin.repository, 'HJK6/pentacle');
  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), pin.commit);
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
}

function verify(daemonRoot, upstream) {
  checkout(daemonRoot, daemon);
  checkout(upstream, chat);
  const identity = JSON.parse(git(daemonRoot, 'show', 'HEAD:services/chat-stream-v2/daemon_identity.json'));
  assert.equal(identity.schema_version, daemon.schema_version);
  assert.equal(chat.schema, 2);
  assert.equal(chat.representation, 'vendored_tree');
  assert.equal(chat.path, 'pentacle-chat-core');
  assert.equal(git(upstream, 'rev-parse', 'HEAD:' + chat.path), chat.upstream_tree);
  assert.equal(git(root, 'rev-parse', 'HEAD:' + chat.path), chat.tree);
  const tree = dir => git(dir, 'ls-tree', '-r', 'HEAD:' + chat.path).split('\n');
  const projection = tree(upstream).filter(line => {
    const file = line.split('\t')[1];
    return !file.startsWith('tests/') || chat.test_fixtures.some(name => file === 'tests/fixtures/' + name);
  });
  assert.deepEqual(tree(root), projection);
  // Web adapter tests only consume the first valid daemon catalog.
  const cases = 'HEAD:test/fixtures/dashboard_catalog/catalog_cases.json';
  const catalog = JSON.parse(git(daemonRoot, 'show', cases));
  assert.deepEqual(JSON.parse(git(root, 'show', cases)), { valid: [catalog.valid[0]] });
  // The reader of Design links belongs to Web alone.
  const design = git(root, 'ls-files', 'lib/design_*').split('\n').filter(file => file !== 'lib/design_routes.cjs');
  assert.ok(design.includes('lib/design_verify_worker.cjs'));
  for (const file of design) assert.equal(git(root, 'rev-parse', 'HEAD:' + file), git(upstream, 'rev-parse', 'HEAD:' + file), file);
  // The Atrium display is an unchanged copy, so its tree is the upstream commit's tree.
  assert.equal(git(root, 'rev-parse', 'HEAD:' + atrium.path), atrium.tree);
  const lock = require('../package-lock.json').packages;
  for (const name of ['chat-core', 'pentacle-chat-core']) {
    assert.equal(lock[''].dependencies[name], 'file:./pentacle-chat-core');
    assert.deepEqual(lock['node_modules/' + name], { resolved: chat.path, link: true });
    assert.equal(fs.realpathSync(path.join(root, 'node_modules', name)), path.join(root, chat.path));
  }
  console.log('Verified daemon %s, chat and Design sources %s, projection %s', daemon.commit, chat.commit, chat.tree);
}

if (require.main === module) {
  assert.ok(process.argv[2], 'Supply a pinned daemon checkout and, if different, a shared source checkout');
  verify(process.argv[2], process.argv[3] || process.argv[2]);
}
