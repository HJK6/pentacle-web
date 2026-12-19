#!/usr/bin/env node
'use strict';

// Build only the public app and its dashboard entry points.
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const { sourceCommit } = require('../lib/web_source.cjs');
const { schema_version: daemonSchemaVersion } = require('../config/pentacle-daemon-pin.json');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'renderer');
const OUT = path.join(RENDERER, 'dist', 'web');

function clientRange() {
  const source = fs.readFileSync(path.join(ROOT, 'main/chat_stream_client.js'), 'utf8');
  const match = source.match(/const DESKTOP_PROTOCOL_RANGE = \{ min: (\d+), max: (\d+) \};/);
  if (!match || +match[1] <= 0 || +match[1] > +match[2]) throw new Error('Invalid client protocol range');
  return { min: +match[1], max: +match[2] };
}

// Icons referenced from <link rel="icon"> / apple-touch-icon are copied next to the page.
function copyIcons(html) {
  const refs = [];
  for (const m of html.matchAll(/<link[^>]+rel="(?:icon|apple-touch-icon|manifest)"[^>]+href="([^"]+)"/g)) refs.push(m[1].replace(/^\//, ''));
  // A web app manifest lists its own icons; ship those too so the page is installable.
  for (const ref of refs.filter((r) => r.endsWith('.webmanifest'))) {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(RENDERER, ref), 'utf8'));
    for (const icon of manifest.icons || []) refs.push(icon.src);
  }
  for (const ref of refs) {
    const from = path.resolve(RENDERER, ref);
    const to = path.join(OUT, ref);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

async function build({ minify = false } = {}) {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  // The new shell and dashboard app pages keep their assets under /next/.
  const nextSource = path.join(RENDERER, 'next');
  const nextOut = path.join(OUT, 'next');
  fs.mkdirSync(nextOut, { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(nextSource, 'entry.js')], bundle: true,
    format: 'iife', target: 'chrome134', platform: 'browser',
    outfile: path.join(nextOut, 'bundle.js'), minify,
    logLevel: 'info',
  });
  for (const name of ['design']) {
    await esbuild.build({
      entryPoints: [path.join(nextSource, name + '-embed-entry.js')], bundle: true,
      format: 'iife', target: 'es2020', platform: 'browser',
      outfile: path.join(nextOut, name + '-embed.bundle.js'), minify, logLevel: 'info',
    });
    fs.copyFileSync(path.join(nextSource, name + '-embed.html'), path.join(nextOut, name + '-embed.html'));
  }
  fs.copyFileSync(path.join(nextSource, 'index.html'), path.join(nextOut, 'index.html'));
  fs.copyFileSync(path.join(nextSource, 'style.css'), path.join(nextOut, 'style.css'));
  fs.copyFileSync(path.join(nextSource, 'report.css'), path.join(nextOut, 'report.css'));
  fs.cpSync(path.join(RENDERER, 'assets/fonts'), path.join(OUT, 'assets/fonts'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'), path.join(nextOut, 'xterm.css'));
  await esbuild.build({
    entryPoints: [path.join(RENDERER, 'src/chat_core_entry.ts')], bundle: true,
    format: 'iife', target: 'chrome134', outfile: path.join(nextOut, 'chat_core.bundle.js'),
  });
  copyIcons(fs.readFileSync(path.join(nextSource, 'index.html'), 'utf8'));
  fs.cpSync(path.join(nextSource, 'fonts'), path.join(nextOut, 'fonts'), { recursive: true });
  fs.copyFileSync(path.join(nextSource, 'pentacle.png'), path.join(nextOut, 'pentacle.png'));

  const range = clientRange();
  if (!Number.isSafeInteger(daemonSchemaVersion) || daemonSchemaVersion <= 0) throw new Error('Invalid pinned schema');
  const metadata = path.join(OUT, 'build-commit.json');
  fs.writeFileSync(metadata + '.tmp', JSON.stringify({
    schema_version: 1,
    build_commit: sourceCommit(),
    daemon_schema_version: daemonSchemaVersion,
    protocol_version: range.max,
    min_protocol_version: range.min,
    max_protocol_version: range.max,
  }) + '\n');
  fs.renameSync(metadata + '.tmp', metadata);

  console.log(`[build:web] wrote ${path.relative(ROOT, OUT)}`);
}

module.exports = { build, OUT, RENDERER };

if (require.main === module) {
  build({ minify: process.argv.includes('--minify') }).catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
  });
}
