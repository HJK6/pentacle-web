'use strict';

// Machine marks in the current app's chat header, through the real cascade in each
// theme. The gate's seeded chats live on two machines, so both marks are drawn.
const { visit, pane, openChat, closeChat } = require('./real_page');

const CHATS = ['local:web-gate-1', 'local2:web-gate-second-host'];
const THEMES = ['dark', 'light', 'cosmic'];

// Runs in the page. Colours are painted on a canvas so any CSS colour syntax and
// any translucent background resolve to the pixels a person would see.
function readMark(mark) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  const layers = [];
  for (let node = mark; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
  const pixel = colour => {
    paint.fillStyle = colour;
    paint.fillRect(0, 0, 1, 1);
    return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  pixel('#fff');
  let behind;
  for (const colour of layers) behind = pixel(colour);
  const style = getComputedStyle(mark);
  const ink = pixel(style.color);
  const luminance = rgb => rgb.map(value => value / 255)
    .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
  const [a, b] = [luminance(ink), luminance(behind)];
  const svg = mark.querySelector('svg');
  return {
    contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05),
    colour: style.color,
    label: mark.getAttribute('aria-label'),
    title: mark.title,
    role: mark.getAttribute('role'),
    width: svg?.getBoundingClientRect().width || 0,
    strokes: [...(svg?.querySelectorAll('[stroke]') || [])].map(node => getComputedStyle(node).stroke),
    shape: svg?.innerHTML || '',
  };
}

async function hostGlyphs(ctx) {
  const { session, report, timeoutMs } = ctx;
  await visit(ctx);
  const theme = await session.eval('document.documentElement.dataset.theme || ""');
  const marks = [];
  try {
    for (const streamId of CHATS) {
      await openChat(ctx, streamId);
      const mark = pane('chat') + ' .next-chat-machine';
      await session.waitFor(`!document.querySelector('${mark}').hidden && !!document.querySelector('${mark} svg')`,
        { timeoutMs, label: 'machine mark for ' + streamId });
      for (const name of THEMES) {
        await session.eval(`document.documentElement.dataset.theme = '${name}'`);
        await session.eval(`Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity)
          .map(a => a.finished.catch(() => null)))`, { awaitPromise: true });
        marks.push({ streamId, theme: name, ...await session.eval(`(${readMark})(document.querySelector('${mark}'))`) });
      }
      await closeChat(ctx);
    }
  } finally {
    await session.eval(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
  }
  report.ok('each machine mark is a labelled image in every theme', marks.length === CHATS.length * THEMES.length
    && marks.every(mark => mark.role === 'img' && mark.label && mark.label === mark.title), { marks });
  report.ok('each machine mark is drawn in its own text colour', marks.every(mark => mark.width > 0
    && mark.strokes.includes(mark.colour) && mark.strokes.every(stroke => stroke === 'none' || stroke === mark.colour)), { marks });
  report.ok('each machine mark has at least 3:1 contrast in every theme', marks.every(mark => mark.contrast >= 3), { marks });
  const first = id => marks.find(mark => mark.streamId === id);
  report.ok('two machines have different shapes and names', first(CHATS[0]).shape !== first(CHATS[1]).shape
    && first(CHATS[0]).label !== first(CHATS[1]).label, { marks });
}

module.exports = { hostGlyphs };
