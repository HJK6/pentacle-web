'use strict';

const { icons, style } = require('../pentacle-chat-core/machine_icons.json');

const SVG_NS = 'http://www.w3.org/2000/svg';
const MACHINE_ICONS = icons.map(({ key, label }) => ({ key, label }));
const GLYPHS = new Map(icons.map(icon => [icon.key, icon.glyph]));

/** One icon of the shared table in one colour, or null for a key this build does not know. */
function machineGlyph(doc, key, { size = 64, color = 'currentColor' } = {}) {
  if (!GLYPHS.has(key)) return null;
  const node = (tag, attributes) => {
    const element = doc.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
    return element;
  };
  const svg = node('svg', { width: size, height: size, viewBox: style.viewBox });
  const group = svg.appendChild(node('g', { fill: style.fill, stroke: color, 'stroke-width': style.stroke_width,
    'stroke-linecap': style.linecap, 'stroke-linejoin': style.linejoin }));
  for (const [tag, { paint, ...shape }] of GLYPHS.get(key)) {
    group.appendChild(node(tag, { ...shape, ...(paint && { fill: color }),
      ...(paint === 'solid' && { stroke: 'none' }), ...(paint === 'tint' && { 'fill-opacity': 0.133 }) }));
  }
  return svg;
}

module.exports = { MACHINE_ICONS, machineGlyph };
