'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { OUT } = require('../scripts/build-web');

test('the next build contains its entry and all local script and style assets', () => {
  const next = path.join(OUT, 'next');
  const html = fs.readFileSync(path.join(next, 'index.html'), 'utf8');
  assert.match(html, /<!--PENTACLE_CONFIG-->/);
  const references = [...html.matchAll(/(?:src|href)="(\/next\/[^"?#]+)"/g)].map(match => match[1]);
  assert.ok(references.length > 0);
  for (const reference of references) {
    const asset = path.join(next, reference.slice('/next/'.length));
    assert.ok(fs.statSync(asset).isFile(), 'entry asset missing');
  }
  const metadata = JSON.parse(fs.readFileSync(path.join(OUT, 'build-commit.json'), 'utf8'));
  assert.ok(Number.isInteger(metadata.min_protocol_version));
  assert.ok(Number.isInteger(metadata.max_protocol_version));
});

test('checkout and archive identify the web commit independently of any parent checkout', t => {
  const { sourceCommit } = require('../lib/web_source.cjs');
  const { verify } = require('../scripts/verify-build.cjs');
  const root = path.resolve(__dirname, '..');
  const sha = sourceCommit(root);
  assert.equal(verify(root, sha).commit, sha);
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'web-export-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  assert.throws(() => sourceCommit(temp), /ENOENT/);
  fs.writeFileSync(path.join(temp, 'build-sha.txt'), sha.slice(0, 8));
  assert.throws(() => sourceCommit(temp), /full web commit/);
  fs.writeFileSync(path.join(temp, 'build-sha.txt'), sha + '\n');
  assert.equal(sourceCommit(temp), sha);
  const output = path.join(temp, 'renderer/dist/web');
  fs.cpSync(OUT, output, { recursive: true });
  fs.unlinkSync(path.join(output, 'next/report.css'));
  assert.throws(() => verify(temp, sha), /report.css/);
});
