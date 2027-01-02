// Workstream C (public_chat_ui): cosmic component library tests.
//
// jsdom unit tests for `renderer/src/cosmic_components.ts`. Each factory is
// asserted to render the expected SVG/DOM structure, and the ported `<Path d>`
// attributes are SNAPSHOTTED against the mobile source
// (`public-mobile/src/components/`) so a future drift is caught.
//
// Run via esbuild bundle -> `node --test` (see scripts/run-tests.js),
// mirroring the existing shared-core view test harness. jsdom is a devDependency.

import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// Module load is document-free (no top-level DOM access), so wiring the jsdom
// globals here — before any test() callback runs a factory — is sufficient.
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
(globalThis as unknown as { document: Document }).document = dom.window.document;
(globalThis as unknown as { window: unknown }).window = dom.window;

import {
  machineSigil,
  arcaneRingFrame,
  starfield,
  bevel,
  bevelPath,
  spark,
  brackets,
  spinner,
  bar,
  pill,
  providerTag,
  statusTag,
  sevTag,
  COSMIC_TOKENS,
  KIND_ACCENT,
  MACHINES,
} from '../renderer/src/cosmic_components';
import machineIcons from '../pentacle-chat-core/machine_icons.json';

function paths(el: Element): string[] {
  return Array.from(el.querySelectorAll('path')).map((p) => p.getAttribute('d') || '');
}

// jsdom normalizes inline-style hex colors to `rgb(r, g, b)`. SVG presentation
// *attributes* (stroke/fill) are NOT normalized, so we only need this for the
// HTML factories' `.style.*` reads.
function rgb(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

// ---------------------------------------------------------------------------
// Verbatim path `d` snapshots copied from the mobile .tsx sources. A reviewer
// (and this test) diffs these against MachineSigil.tsx etc.
// ---------------------------------------------------------------------------

const SPARK_PATH = 'M12 1.5 L13.8 9.3 L21.5 11.1 L13.8 12.9 L12 20.7 L10.2 12.9 L2.5 11.1 L10.2 9.3 Z';

// ---------------------------------------------------------------------------
// machineSigil
// ---------------------------------------------------------------------------

test('machineSigil returns a 64x64 <svg> with round-cap 2.4 stroke group', () => {
  const el = machineSigil('djinni');
  assert.equal(el.tagName.toLowerCase(), 'svg');
  assert.equal(el.getAttribute('viewBox'), '0 0 64 64');
  const g = el.querySelector('g');
  assert.ok(g, 'has a <g> wrapper');
  assert.equal(g!.getAttribute('stroke-width'), '2.4');
  assert.equal(g!.getAttribute('stroke-linecap'), 'round');
  assert.equal(g!.getAttribute('stroke-linejoin'), 'round');
  assert.equal(g!.getAttribute('fill'), 'none');
});

test('machineSigil defaults color to the kind accent', () => {
  const g = machineSigil('mage').querySelector('g')!;
  assert.equal(g.getAttribute('stroke'), KIND_ACCENT.mage);
  assert.equal(KIND_ACCENT.mage, '#1f5bff');
  // explicit override wins
  const g2 = machineSigil('mage', { color: '#abcdef' }).querySelector('g')!;
  assert.equal(g2.getAttribute('stroke'), '#abcdef');
});

test('machineSigil draws every shape of the shared table in the kind accent', () => {
  for (const kind of Object.keys(KIND_ACCENT) as Array<keyof typeof KIND_ACCENT>) {
    const drawn = Array.from(machineSigil(kind).querySelectorAll('g > *'));
    const { glyph } = machineIcons.icons.find((icon) => icon.key === kind)!;
    assert.equal(drawn.length, glyph.length, kind);
    glyph.forEach(([tag, { paint, ...shape }]: any, index) => {
      assert.equal(drawn[index].tagName, tag);
      for (const [name, value] of Object.entries(shape)) assert.equal(drawn[index].getAttribute(name), String(value));
      assert.equal(drawn[index].getAttribute('fill'), paint ? KIND_ACCENT[kind] : null);
      assert.equal(drawn[index].getAttribute('stroke'), paint === 'solid' ? 'none' : null);
      assert.equal(drawn[index].getAttribute('fill-opacity'), paint === 'tint' ? '0.133' : null);
    });
  }
});

// ---------------------------------------------------------------------------
// arcaneRingFrame
// ---------------------------------------------------------------------------

test('arcaneRingFrame draws outer ring + dashed inner + 12 ticks and hosts the sigil', () => {
  const frame = arcaneRingFrame({ machine: 'mage', size: 80 });
  assert.equal(frame.tagName.toLowerCase(), 'div');
  const ring = frame.querySelector('svg[viewBox="0 0 100 100"]')!;
  assert.ok(ring, 'ring svg present');
  // The ring svg contains only its own 2 circles + 12 ticks; the sigil is a
  // sibling in the frame, so an unscoped query stays within the ring.
  const circles = Array.from(ring.querySelectorAll('circle'));
  assert.equal(circles.length, 2);
  assert.equal(circles[0].getAttribute('r'), '47');
  assert.equal(circles[0].getAttribute('stroke-width'), '1.4');
  assert.equal(circles[1].getAttribute('r'), '34');
  assert.equal(circles[1].getAttribute('stroke-dasharray'), '1.5 3');
  assert.equal(ring.querySelectorAll('line').length, 12, '12 ticks');
  // accent resolved from the machine, and the mage sigil is embedded
  assert.equal(circles[0].getAttribute('stroke'), MACHINES['mage'].accent);
  const sigil = frame.querySelector('svg[viewBox="0 0 64 64"]');
  assert.ok(sigil, 'embeds the machine sigil svg');
});

test('arcaneRingFrame honors explicit children over the sigil', () => {
  const marker = document.createElement('span');
  marker.id = 'child-marker';
  const frame = arcaneRingFrame({ size: 64, children: marker });
  assert.ok(frame.querySelector('#child-marker'));
  assert.equal(frame.querySelector('svg[viewBox="0 0 64 64"]'), null);
});

// ---------------------------------------------------------------------------
// starfield
// ---------------------------------------------------------------------------

test('starfield renders a deterministic 44-dot field (same seed/positions as mobile)', () => {
  const field = starfield();
  const dots = field.querySelectorAll('.cosmic-star');
  assert.equal(dots.length, 44);
  // Re-derive the first star from the mobile LCG (seed 7).
  let s = 7;
  const rnd = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
  const x0 = rnd() * 100;
  const y0 = rnd() * 100;
  const first = dots[0] as HTMLElement;
  assert.equal(first.style.left, `${x0}%`);
  assert.equal(first.style.top, `${y0}%`);
  assert.equal(first.style.backgroundColor, rgb(COSMIC_TOKENS.palette.star));
});

// ---------------------------------------------------------------------------
// bevel
// ---------------------------------------------------------------------------

test('bevel cuts top-right + bottom-left corners (verbatim path formula)', () => {
  const el = bevel({ width: 100, height: 40, cut: 12 });
  assert.equal(el.tagName.toLowerCase(), 'svg');
  const d = el.querySelector('path')!.getAttribute('d');
  // bevel = min(12, 50, 20) = 12 -> M0 0 H88 L100 12 V40 H12 L0 28 Z
  assert.equal(d, 'M0 0 H88 L100 12 V40 H12 L0 28 Z');
  assert.equal(bevelPath(100, 40, 12), 'M0 0 H88 L100 12 V40 H12 L0 28 Z');
  assert.equal(el.querySelector('path')!.getAttribute('fill'), COSMIC_TOKENS.palette.panel);
});

test('bevelPath clamps cut to half the smaller dimension and empties on zero size', () => {
  // cut clamped to height/2 = 5
  assert.equal(bevelPath(100, 10, 12), 'M0 0 H95 L100 5 V10 H5 L0 5 Z');
  assert.equal(bevelPath(0, 40, 12), '');
});

// ---------------------------------------------------------------------------
// atoms
// ---------------------------------------------------------------------------

test('spark is a 24x24 star path filled with the accent', () => {
  const el = spark({ color: '#3dff66' });
  assert.equal(el.getAttribute('viewBox'), '0 0 24 24');
  assert.equal(el.querySelector('path')!.getAttribute('d'), SPARK_PATH);
  assert.equal(el.querySelector('path')!.getAttribute('fill'), '#3dff66');
});

test('brackets renders the </> chevrons', () => {
  const el = brackets();
  assert.deepEqual(paths(el), ['M9 7l-5 5 5 5', 'M15 7l5 5-5 5']);
  assert.equal(el.querySelector('path')!.getAttribute('stroke-width'), '2.2');
});

test('spinner renders track + dashed arc and injects rotation keyframes once', () => {
  const el = spinner({ size: 30, strokeWidth: 3 });
  const circles = el.querySelectorAll('circle');
  assert.equal(circles.length, 2);
  assert.equal(circles[0].getAttribute('stroke-opacity'), '0.18');
  const radius = (30 - 3) / 2;
  const c = 2 * Math.PI * radius;
  assert.equal(circles[1].getAttribute('stroke-dasharray'), `${c * 0.75} ${c * 0.25}`);
  // keyframes injected exactly once
  spinner();
  assert.equal(document.querySelectorAll('#cosmic-spinner-keyframes').length, 1);
});

test('bar clamps the fill width to 0..100', () => {
  assert.equal((bar({ pct: 150, color: '#fff' }).firstElementChild as HTMLElement).style.width, '100%');
  assert.equal((bar({ pct: -5, color: '#fff' }).firstElementChild as HTMLElement).style.width, '0%');
  assert.equal((bar({ pct: 42, color: '#fff' }).firstElementChild as HTMLElement).style.width, '42%');
});

test('pill renders a tinted bordered label', () => {
  const el = pill('SUMMON', { color: '#1f5bff' });
  assert.equal(el.textContent, 'SUMMON');
  assert.equal(el.style.borderColor, rgb('#1f5bff'));
});

// ---------------------------------------------------------------------------
// tags
// ---------------------------------------------------------------------------

test('providerTag(claude) shows the spark + "Claude"', () => {
  const el = providerTag('claude');
  assert.equal(el.querySelector('path')!.getAttribute('d'), SPARK_PATH);
  assert.match(el.textContent || '', /Claude/);
});

test('providerTag(codex) shows the </> brackets + "Codex"', () => {
  const el = providerTag('PROVIDER_C');
  assert.deepEqual(paths(el), ['M9 7l-5 5 5 5', 'M15 7l5 5-5 5']);
  assert.match(el.textContent || '', /Codex/);
});

test('statusTag(working) shows the spinner ring; idle shows a plain circle', () => {
  const working = statusTag('working');
  assert.ok(working.querySelector('.activity-spinner'), 'shared spinner present while working');
  assert.equal(working.querySelector('.cosmic-spinner'), null);
  assert.equal((working.textContent || '').trim(), '');

  const idle = statusTag('idle');
  assert.equal(idle.querySelector('.cosmic-spinner'), null);
  const circle = idle.querySelector('circle')!;
  assert.equal(circle.getAttribute('r'), '5');
  assert.equal(circle.getAttribute('stroke'), COSMIC_TOKENS.palette.muted);
  assert.match(idle.textContent || '', /Idle/);
});

test('statusTag(unresponsive) renders the exact client label', () => {
  const unresponsive = statusTag('unresponsive');
  assert.equal(unresponsive.querySelector('.activity-spinner'), null);
  assert.match(unresponsive.textContent || '', /Unresponsive/);
});

test('sevTag(critical) uses the critical hex and an uppercased label', () => {
  const el = sevTag('critical');
  assert.equal(el.textContent, 'CRITICAL');
  assert.equal(COSMIC_TOKENS.severity.critical, '#ff2e3e');
  assert.equal(el.style.borderColor, rgb('#ff2e3e'));
  // background is the critical hex at ~6% alpha (`${color}10`) -> rgba base match
  assert.match(el.style.backgroundColor, /^rgba\(255, 46, 62,/);
});

test('sevTag maps info/warning to their hexes', () => {
  assert.equal(sevTag('info').style.borderColor, rgb('#3dff66'));
  assert.equal(sevTag('warning').style.borderColor, rgb('#ffb53d'));
});
