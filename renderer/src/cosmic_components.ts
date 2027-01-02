// Public component layer (public cosmic component contract): cosmic component library port.
//
// Vanilla DOM / inline-SVG factory functions reimplementing the public
// DOM cosmic component library so the browser renderer can
// render the same "cosmic / arcane" sigils, frames, atoms and tags WITHOUT
// public DOM. Each factory returns a live DOM node (`SVGElement` /
// `HTMLElement`); string consumers (e.g. the innerHTML path in
// `shared_transcript_view.ts`) can use `node.outerHTML`.
//
// SVG fidelity is the bar: every `<Path d=...>` / `<Circle>` / `<Line>` /
// `<Ellipse>` and the MageStar / sun-ray / petal / star-seed helpers are ported
// derived from the public component fixtures under
// `public component fixtures/`:
//   MachineSigil.tsx, ArcaneRingFrame.tsx, Starfield.tsx, Bevel.tsx,
//   ArcaneAtoms.tsx, ProviderTag.tsx, StatusTag.tsx, SevTag.tsx
// Flat reskin — no shadows/glows.
//
// Tokens: public component layer owns `renderer/src/cosmic_tokens.ts` — the SINGLE source
// of truth, derived from the public token set. C
// originally duplicated the few values it needs as an inline `COSMIC_TOKENS`
// (with a TODO to reconcile once B landed). That inline copy is now REMOVED:
// `COSMIC_TOKENS` below is mapped directly onto B's typed exports so the palette
// / fonts / type-scale / spacing / status / severity values have exactly one
// definition. The export name + shape (palette/fonts/type/spacing/status/
// severity) are preserved so existing consumers and the component tests are
// unaffected.

import {
  palette,
  Fonts,
  TypeScale,
  Spacing,
  STATUS,
  SEV,
  MACHINES as TOKEN_MACHINES,
} from './cosmic_tokens';
import { machineGlyph } from '../machine_glyph';

// ---------------------------------------------------------------------------
// Tokens (single source of truth: renderer/src/cosmic_tokens.ts)
// ---------------------------------------------------------------------------

export const COSMIC_TOKENS = {
  palette,
  fonts: Fonts,
  type: TypeScale,
  spacing: Spacing,
  status: STATUS,
  severity: SEV,
} as const;

export type MachineSigilKind = 'djinni' | 'sun' | 'mage' | 'flower' | 'ibis';
export type ProviderKind = 'claude' | 'codex';
export type WorkStatus = 'working' | 'idle';
export type Severity = 'info' | 'warning' | 'critical';

// MACHINES name->{kind,accent,epithet} — re-exported from the single source of
// truth (cosmic_tokens.ts) so the machine table is not duplicated here.
export const MACHINES = TOKEN_MACHINES;

// Per-kind accent — used as the default sigil color. public fixture sigil
// defaults `color` to palette.green and relies on callers (ArcaneRingFrame /
// screens) to pass the machine accent; per the public component contract ("color
// defaults to the machine accent") we default to the kind's accent instead.
// Derived from MACHINES so it stays in lockstep with the single source of truth.
// This does NOT affect any ported path `d` — only the stroke color.
export const KIND_ACCENT: Record<MachineSigilKind, string> = {
  djinni: MACHINES['djinni'].accent,
  sun: MACHINES['sun'].accent,
  mage: MACHINES['mage'].accent,
  flower: MACHINES['flower'].accent,
  ibis: MACHINES['ibis'].accent,
};

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

type Attrs = Record<string, string | number | undefined>;

function setAttrs(node: Element, attrs: Attrs): void {
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    node.setAttribute(key, String(value));
  }
}

// Create an SVG-namespaced element with attributes + optional children.
function svg(tag: string, attrs: Attrs = {}, children: Element[] = []): SVGElement {
  const node = document.createElementNS(SVG_NS, tag) as SVGElement;
  setAttrs(node, attrs);
  for (const child of children) node.appendChild(child);
  return node;
}

// Create an HTML element with inline styles + optional attrs/children/text.
function html<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts: { style?: Partial<CSSStyleDeclaration>; attrs?: Attrs; text?: string; children?: Node[] } = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts.style) Object.assign(node.style, opts.style);
  if (opts.attrs) setAttrs(node, opts.attrs);
  if (opts.text !== undefined) node.textContent = opts.text;
  if (opts.children) for (const child of opts.children) node.appendChild(child);
  return node;
}

function path(d: string, extra: Attrs = {}): SVGElement {
  return svg('path', { d, ...extra });
}

// ---------------------------------------------------------------------------
// MachineSigil.tsx -> machineSigil(kind, opts?)
// ---------------------------------------------------------------------------

export type MachineSigilOpts = { size?: number; color?: string };

// The drawings live in the shared table. This only adds the accent of the kind.
export function machineSigil(kind: MachineSigilKind, opts: MachineSigilOpts = {}): SVGElement {
  return machineGlyph(document, kind, { size: opts.size ?? 64, color: opts.color ?? KIND_ACCENT[kind] });
}

// ---------------------------------------------------------------------------
// ArcaneRingFrame.tsx -> arcaneRingFrame(opts)
// ---------------------------------------------------------------------------

export type ArcaneRingFrameOpts = {
  size?: number;
  color?: string;
  kind?: MachineSigilKind;
  machine?: keyof typeof MACHINES;
  sigilSize?: number;
  children?: Node;
};

export function arcaneRingFrame(opts: ArcaneRingFrameOpts = {}): HTMLElement {
  const size = opts.size ?? 64;
  const machineMeta = opts.machine ? MACHINES[opts.machine] : undefined;
  const accent = opts.color ?? machineMeta?.accent ?? COSMIC_TOKENS.palette.green;
  const sigilKind = opts.kind ?? machineMeta?.kind;

  const frame = html('div', {
    attrs: { class: 'cosmic-ring-frame' },
    style: {
      width: `${size}px`,
      height: `${size}px`,
      position: 'relative',
      flexShrink: '0',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    },
  });

  const ring = svg('svg', { width: size, height: size, viewBox: '0 0 100 100' });
  Object.assign((ring as unknown as SVGElement & { style: CSSStyleDeclaration }).style, {
    position: 'absolute',
    top: '0',
    left: '0',
  });
  ring.appendChild(svg('circle', { cx: 50, cy: 50, r: 47, fill: 'none', stroke: accent, 'stroke-width': 1.4, opacity: 0.6 }));
  ring.appendChild(
    svg('circle', {
      cx: 50,
      cy: 50,
      r: 34,
      fill: 'none',
      stroke: accent,
      'stroke-width': 0.8,
      'stroke-dasharray': '1.5 3',
      opacity: 0.45,
    }),
  );
  for (let a = 0; a < 360; a += 30) {
    const rad = (a * Math.PI) / 180;
    const r = (a / 30) % 3 === 0 ? 38 : 41;
    ring.appendChild(
      svg('line', {
        x1: 50 + r * Math.cos(rad),
        y1: 50 + r * Math.sin(rad),
        x2: 50 + 45 * Math.cos(rad),
        y2: 50 + 45 * Math.sin(rad),
        stroke: accent,
        'stroke-width': 1,
        opacity: 0.5,
      }),
    );
  }
  frame.appendChild(ring);

  if (opts.children) {
    frame.appendChild(opts.children);
  } else if (sigilKind) {
    frame.appendChild(machineSigil(sigilKind, { size: opts.sigilSize ?? size * 0.62, color: accent }));
  }

  return frame;
}

// ---------------------------------------------------------------------------
// Starfield.tsx -> starfield(opts)
// ---------------------------------------------------------------------------

export type StarfieldOpts = { n?: number; seed?: number };

type Star = { x: number; y: number; r: number; o: number };

// Deterministic LCG seed -> star list (ported verbatim from Starfield.tsx).
function makeStars(n = 44, seed = 7): Star[] {
  let s = seed;
  const rnd = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
  return Array.from({ length: n }, () => ({
    x: rnd() * 100,
    y: rnd() * 100,
    r: 0.7 + rnd() * 1.8,
    o: 0.14 + rnd() * 0.45,
  }));
}

const DEFAULT_STARS = makeStars();

export function starfield(opts: StarfieldOpts = {}): HTMLElement {
  const n = opts.n ?? 44;
  const seed = opts.seed ?? 7;
  const stars = n === 44 && seed === 7 ? DEFAULT_STARS : makeStars(n, seed);

  const root = html('div', {
    attrs: { class: 'cosmic-starfield' },
    style: {
      position: 'absolute',
      top: '0',
      left: '0',
      right: '0',
      bottom: '0',
      overflow: 'hidden',
      pointerEvents: 'none',
    },
  });

  for (const star of stars) {
    root.appendChild(
      html('div', {
        attrs: { class: 'cosmic-star' },
        style: {
          position: 'absolute',
          left: `${star.x}%`,
          top: `${star.y}%`,
          width: `${star.r}px`,
          height: `${star.r}px`,
          borderRadius: `${star.r / 2}px`,
          opacity: String(star.o),
          backgroundColor: COSMIC_TOKENS.palette.star,
        },
      }),
    );
  }
  return root;
}

// ---------------------------------------------------------------------------
// Bevel.tsx -> bevel(opts)
// ---------------------------------------------------------------------------

export type BevelOpts = {
  width: number;
  height: number;
  cut?: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
};

// Beveled path (cut top-right + bottom-left). Ported verbatim from Bevel.tsx:
//   `M0 0 H${width - bevel} L${width} ${bevel} V${height} H${bevel} L0 ${height - bevel} Z`
// Exported so consumers (public component layer) can recompute on resize (public uses
// onLayout); `bevel()` itself snapshots the path for the given dimensions.
export function bevelPath(width: number, height: number, cut: number = COSMIC_TOKENS.spacing.bevelCard): string {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const b = Math.min(cut, w / 2, h / 2);
  if (!w || !h) return '';
  return `M0 0 H${w - b} L${w} ${b} V${h} H${b} L0 ${h - b} Z`;
}

export function bevel(opts: BevelOpts): SVGElement {
  const { width, height } = opts;
  const cut = opts.cut ?? COSMIC_TOKENS.spacing.bevelCard;
  const fill = opts.fill ?? COSMIC_TOKENS.palette.panel;
  const stroke = opts.stroke ?? COSMIC_TOKENS.palette.line;
  const strokeWidth = opts.strokeWidth ?? 1;

  const root = svg('svg', {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: 'none',
    class: 'cosmic-bevel',
  });
  (root as unknown as { style: CSSStyleDeclaration }).style.pointerEvents = 'none';
  root.appendChild(path(bevelPath(width, height, cut), { fill, stroke, 'stroke-width': strokeWidth }));
  return root;
}

// ---------------------------------------------------------------------------
// ArcaneAtoms.tsx -> spark() / brackets() / spinner() / bar() (+ pill())
// ---------------------------------------------------------------------------

export type IconOpts = { size?: number; color?: string };

export function spark(opts: IconOpts = {}): SVGElement {
  const size = opts.size ?? 12;
  const color = opts.color ?? COSMIC_TOKENS.palette.green;
  const root = svg('svg', { width: size, height: size, viewBox: '0 0 24 24' });
  root.appendChild(path('M12 1.5 L13.8 9.3 L21.5 11.1 L13.8 12.9 L12 20.7 L10.2 12.9 L2.5 11.1 L10.2 9.3 Z', { fill: color }));
  return root;
}

export function brackets(opts: IconOpts = {}): SVGElement {
  const size = opts.size ?? 12;
  const color = opts.color ?? COSMIC_TOKENS.palette.green;
  const root = svg('svg', { width: size, height: size, viewBox: '0 0 24 24' });
  const common: Attrs = {
    stroke: color,
    'stroke-width': 2.2,
    fill: 'none',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  };
  root.appendChild(path('M9 7l-5 5 5 5', common));
  root.appendChild(path('M15 7l5 5-5 5', common));
  return root;
}

// One-time @keyframes for the spinner rotation (public uses Animated.loop /
// 900ms linear). Self-contained so the atom works without external CSS.
function ensureSpinnerKeyframes(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById('cosmic-spinner-keyframes')) return;
  const style = document.createElement('style');
  style.id = 'cosmic-spinner-keyframes';
  style.textContent = '@keyframes cosmic-spin{to{transform:rotate(360deg)}}';
  (document.head || document.documentElement).appendChild(style);
}

export type SpinnerOpts = IconOpts & { strokeWidth?: number };

export function spinner(opts: SpinnerOpts = {}): HTMLElement {
  const size = opts.size ?? 30;
  const color = opts.color ?? COSMIC_TOKENS.palette.green;
  const strokeWidth = opts.strokeWidth ?? 3;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  ensureSpinnerKeyframes();

  const wrap = html('div', {
    attrs: { class: 'cosmic-spinner' },
    style: {
      width: `${size}px`,
      height: `${size}px`,
      animation: 'cosmic-spin 0.9s linear infinite',
    },
  });
  const root = svg('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}` });
  root.appendChild(
    svg('circle', {
      cx: size / 2,
      cy: size / 2,
      r: radius,
      stroke: color,
      'stroke-width': strokeWidth,
      'stroke-opacity': 0.18,
      fill: 'none',
    }),
  );
  root.appendChild(
    svg('circle', {
      cx: size / 2,
      cy: size / 2,
      r: radius,
      stroke: color,
      'stroke-width': strokeWidth,
      'stroke-dasharray': `${circumference * 0.75} ${circumference * 0.25}`,
      'stroke-linecap': 'round',
      fill: 'none',
    }),
  );
  wrap.appendChild(root);
  return wrap;
}

export type BarOpts = { pct: number; color: string };

export function bar(opts: BarOpts): HTMLElement {
  const width = Math.max(0, Math.min(100, opts.pct));
  const track = html('div', {
    attrs: { class: 'cosmic-bar-track' },
    style: {
      height: '6px',
      borderRadius: '999px',
      backgroundColor: COSMIC_TOKENS.palette.codePanel,
      overflow: 'hidden',
    },
  });
  track.appendChild(
    html('div', {
      attrs: { class: 'cosmic-bar-fill' },
      style: {
        width: `${width}%`,
        height: '100%',
        borderRadius: '999px',
        backgroundColor: opts.color,
      },
    }),
  );
  return track;
}

// Pill (ArcaneAtoms.Pill) — border + tinted bg, JetBrains Mono label.
export function pill(text: string, opts: { color?: string } = {}): HTMLElement {
  const color = opts.color ?? COSMIC_TOKENS.palette.green;
  return html('div', {
    attrs: { class: 'cosmic-pill' },
    style: {
      borderWidth: '1px',
      borderStyle: 'solid',
      borderColor: color,
      backgroundColor: `${color}12`,
      borderRadius: '999px',
      padding: '4px 8px',
      fontFamily: COSMIC_TOKENS.fonts.jetBrainsMono.medium,
      fontSize: `${COSMIC_TOKENS.type.label}px`,
      letterSpacing: '0.6px',
      color,
    },
    text,
  });
}

// ---------------------------------------------------------------------------
// ProviderTag.tsx -> providerTag(provider, opts?)
// ---------------------------------------------------------------------------

export type ProviderTagOpts = { color?: string };

export function providerTag(provider: ProviderKind | string, opts: ProviderTagOpts = {}): HTMLElement {
  const color = opts.color ?? COSMIC_TOKENS.palette.green;
  const isClaude = String(provider).toLowerCase() === 'claude';

  const root = html('div', {
    attrs: { class: 'cosmic-provider-tag' },
    style: { display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '5px' },
  });
  root.appendChild(isClaude ? spark({ size: 12, color }) : brackets({ size: 12, color }));
  root.appendChild(
    html('span', {
      attrs: { class: 'cosmic-provider-tag-label' },
      style: {
        fontFamily: COSMIC_TOKENS.fonts.jetBrainsMono.medium,
        fontSize: `${COSMIC_TOKENS.type.meta}px`,
        letterSpacing: '0.5px',
        color,
      },
      text: isClaude ? 'Claude' : 'Codex',
    }),
  );
  return root;
}

// ---------------------------------------------------------------------------
// StatusTag.tsx -> statusTag(status, opts?)
// ---------------------------------------------------------------------------

export type StatusTagOpts = { color?: string };

export function statusTag(status: WorkStatus | string, opts: StatusTagOpts = {}): HTMLElement {
  const normalizedStatus = String(status).toLowerCase();
  const working = normalizedStatus === 'working';
  const label = normalizedStatus
    ? `${normalizedStatus.slice(0, 1).toUpperCase()}${normalizedStatus.slice(1)}`
    : 'Idle';
  const accent = opts.color ?? (working ? COSMIC_TOKENS.status.working : COSMIC_TOKENS.palette.muted);

  const root = html('div', {
    attrs: { class: 'cosmic-status-tag' },
    style: { display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '5px' },
  });

  if (working) {
    root.appendChild(
      html('span', {
        attrs: { class: 'activity-spinner' },
        style: {
          borderColor: `${accent}4D`,
          borderTopColor: accent,
        },
      }),
    );
  } else {
    const idle = svg('svg', { width: 12, height: 12, viewBox: '0 0 12 12' });
    idle.appendChild(svg('circle', { cx: 6, cy: 6, r: 5, fill: 'none', stroke: accent, 'stroke-width': 1.6, opacity: 0.6 }));
    root.appendChild(idle);
  }

  if (!working) {
    root.appendChild(
      html('span', {
        attrs: { class: 'cosmic-status-tag-label' },
        style: {
          fontFamily: COSMIC_TOKENS.fonts.jetBrainsMono.medium,
          fontSize: `${COSMIC_TOKENS.type.label}px`,
          letterSpacing: '1px',
          color: accent,
        },
        text: label,
      }),
    );
  }
  return root;
}

// ---------------------------------------------------------------------------
// SevTag.tsx -> sevTag(severity)
// ---------------------------------------------------------------------------

function severityColor(severity: string): string {
  const key = severity.toLowerCase() as Severity;
  return COSMIC_TOKENS.severity[key] ?? COSMIC_TOKENS.palette.green;
}

export function sevTag(severity: Severity | string): HTMLElement {
  const label = String(severity || 'info').toUpperCase();
  const color = severityColor(label);

  return html('div', {
    attrs: { class: 'cosmic-sev-tag' },
    style: {
      alignSelf: 'flex-start',
      borderWidth: '1px',
      borderStyle: 'solid',
      borderColor: color,
      backgroundColor: `${color}10`,
      borderRadius: '999px',
      padding: '2px 7px',
      fontFamily: COSMIC_TOKENS.fonts.jetBrainsMono.bold,
      fontSize: `${COSMIC_TOKENS.type.label}px`,
      letterSpacing: '0.6px',
      color,
    },
    text: label,
  });
}
