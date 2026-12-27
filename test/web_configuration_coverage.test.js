const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');

test('Web host settings reference and example cover every directly read top-level key', () => {
  const files = [...fs.readdirSync(path.join(root, 'main')).filter(n => n.endsWith('.js')).map(n => `main/${n}`)];
  const keys = new Set();
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const match of source.matchAll(/\b(?:CONFIG|config|cfg|_cfg)(?:\?\.|\.)([A-Za-z_$][\w$]*)/g)) keys.add(match[1]);
  }
  const docs = fs.readFileSync(path.join(root, 'docs/configuration.md'), 'utf8');
  const example = fs.readFileSync(path.join(root, 'pentacle.config.example.js'), 'utf8');
  for (const key of ['appName', 'chatStream', 'dashboards', 'features', 'hostColors', 'hostNames',
    'hosts', 'localHostId', 'localWsl', 'mic', 'micServerUrl', 'peers', 'remote', 'tmux']) {
    assert.ok(keys.has(key), 'direct host setting missing from extraction: ' + key);
  }
  for (const key of keys) {
    assert.ok(docs.includes(`\`${key}\``), `reference missing ${key}`);
    assert.ok(new RegExp(`\\b${key}\\b`).test(example), `example missing ${key}`);
  }
});

test('Web production files contain no anonymized identity residue', () => {
  const files = ['config-loader.js', 'pentacle.config.example.js', 'README.md', 'docs/configuration.md'];
  function collect(dir) {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (entry.name === 'dist') continue; // generated bundle contains separately owned chat-core
      const relative = `${dir}/${entry.name}`;
      if (entry.isDirectory()) collect(relative);
      else if (/\.(?:js|ts|css|html|md)$/.test(entry.name)) files.push(relative);
    }
  }
  collect('renderer'); collect('main');
  const remaining = files.filter(file => ['host' + 'a', 'host' + 'b', 'host' + 'c', 'ab' + 'ra'].some(token => fs.readFileSync(path.join(root, file), 'utf8').includes(token)));
  assert.deepEqual(remaining, []);
});
