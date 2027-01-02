'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const { freezeWebDist } = require('../server/web_build_id');
const { schema_version } = require('../config/pentacle-daemon-pin.json');

// Emit a stable inventory for comparing a clean build and a release archive.
function verify(root, expected) {
  assert.match(expected, /^[0-9a-f]{40}$/);
  const dist = freezeWebDist(path.join(root, 'renderer/dist/web'), () => true);
  assert.equal(dist.buildCommit, expected);
  assert.equal(dist.daemonSchemaVersion, schema_version);
  assert.ok(dist.buildId && dist.minProtocolVersion <= dist.protocolVersion && dist.protocolVersion <= dist.maxProtocolVersion);
  const required = new Set(['build-commit.json', 'next/index.html', 'next/design-embed.html', 'next/dashboard-embed.html', 'next/pentacle.png',
    'assets/fonts/LICENSE-IBM-Plex.txt', 'assets/fonts/LICENSE-Space-Grotesk.txt', 'assets/fonts/README.md']);
  const text = file => {
    assert.ok(dist.files.get(file)?.length, 'missing ' + file);
    return dist.files.get(file).toString();
  };
  const bundle = text('next/bundle.js');
  // The terminal and Atrium are loaded on demand. Their URLs must be embedded in this
  // particular entry bundle, and stale chunks must fail the exact file check.
  for (const name of ['terminal', 'atrium']) for (const ext of ['js', 'css']) {
    const chunks = new Set([...bundle.matchAll(/\/next\/((terminal|atrium)-[A-Z0-9]{8}\.(js|css))\b/g)]
      .filter(match => match[2] === name && match[3] === ext).map(match => 'next/' + match[1]));
    assert.equal(chunks.size, 1, 'expected one ' + name + ' ' + ext + ' URL');
    required.add([...chunks][0]);
    // Atrium's two pictures are named only in its own script.
    if (name === 'atrium' && ext === 'js') {
      const pictures = new Set([...text([...chunks][0]).matchAll(/\/next\/((?:castle|ship)-[A-Z0-9]{8}\.webp)\b/g)].map(match => 'next/' + match[1]));
      assert.equal(pictures.size, 2, 'expected two Atrium pictures');
      for (const picture of pictures) required.add(picture);
    }
  }
  for (const file of ['next/index.html', 'next/design-embed.html', 'next/dashboard-embed.html', 'next/style.css', 'next/report.css']) {
    for (const [, ref] of text(file).matchAll(/(?:src="|href="|url\(['"]?)([^'")\s]+)/g)) {
      if (ref.startsWith('data:')) continue;
      const resolved = new URL(ref, 'https://fixture.invalid/' + file);
      assert.equal(resolved.origin, 'https://fixture.invalid');
      required.add(resolved.pathname.slice(1));
    }
  }
  const manifest = JSON.parse(text('manifest.webmanifest'));
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  for (const size of ['192x192', '512x512']) assert.ok(manifest.icons.some(icon => icon.sizes === size));
  for (const icon of manifest.icons) required.add(icon.src);
  assert.deepEqual([...dist.files.keys()].sort(), [...required].sort());
  const assets = {};
  for (const file of [...required].sort()) {
    const bytes = dist.files.get(file);
    assert.ok(bytes.length, file);
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    if (file.startsWith('assets/') && file.endsWith('.png')) assert.ok(file.endsWith('.' + digest.slice(0, 12) + '.png'), file);
    assets[file] = digest;
  }
  return { commit: dist.buildCommit, build_id: dist.buildId, assets };
}

if (require.main === module) console.log(JSON.stringify(verify(path.join(__dirname, '..'), process.argv[2]), null, 2));
module.exports = { verify };
