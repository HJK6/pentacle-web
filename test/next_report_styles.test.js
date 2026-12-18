'use strict';

// The new client draws a report with the viewer's own styles and fonts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const renderer = path.join(__dirname, '..', 'renderer');
const read = name => fs.readFileSync(path.join(renderer, name), 'utf8');

test('the report viewer styles ship as /next/report.css with their fonts', () => {
  const css = read('next/report.css');
  assert.match(css, /^\/\* ── Report asset design faces/);
  assert.match(css, /@font-face \{ font-family: 'Space Grotesk'/);
  assert.match(css, /\.slot-asset-report \{/);
  assert.match(css, /\.slot-asset-report-panel/);
  assert.match(css, /url\('\.\.\/assets\/fonts\/SpaceGrotesk-400\.woff2'\)/);
  assert.doesNotMatch(css, /url\('assets\//);
  assert.doesNotMatch(css, /grid-cell|report-viewer:/);
  for (const font of css.matchAll(/url\('\.\.\/(assets\/fonts\/[^']+)'\)/g)) {
    assert.ok(fs.existsSync(path.join(renderer, font[1])), font[1]);
  }
  assert.match(read('next/index.html'), /href="\/next\/report\.css"><link rel="stylesheet" href="\/next\/style\.css"/);
});

test('the new client supplies the two font tokens the report styles fall back on, as the desktop does', () => {
  const token = (css, name) => css.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
  const next = read('next/style.css');
  assert.equal(token(next, '--cosmic-font-display'), "'Rajdhani_600SemiBold', 'Rajdhani_500Medium', 'Rajdhani', sans-serif");
  assert.equal(token(next, '--cosmic-font-mono'), "'JetBrainsMono_400Regular', 'JetBrains Mono', 'SF Mono', monospace");
});
