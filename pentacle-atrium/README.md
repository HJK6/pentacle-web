# Atrium

A live cutaway for a wall display. Rooms grow with the crew. Choose a castle
or a spaceship. The same scene works offline with synthetic data.

## Run the demo

With Node.js 22 or newer and npm, run `npm ci`, `npm test`, then
`npm run build`. Open `demo.html` in a browser. Switch themes with the
button. Select a room to see its name beside it. Every eight seconds the sample moves a group and wakes or rests
the advisor. No login, server or external feed is needed.

## Use your own feed

Include `dist/atrium.css` and `dist/atrium.js` in a page. Give the target
element a width and height. Send a complete snapshot whenever your team
changes. Reuse stable IDs across frames. No polling or transport is built in.

```js
const scene = Atrium.mount(document.querySelector('main'));
scene.update({
  v: 1, connected: true,
  lanes: [{ id: '1', title: 'Workshop', state: 'active' }],
  agents: [{ id: 'a', lane: '1', role: 'worker', state: 'working' }]
}, 'castle');
```

To let people open a room, pass a callback. It receives the lane ID on
click, tap or keyboard. Your page decides what to show. Commons has no
lane and stays closed. Without the callback the display is hands-free.

```js
const scene = Atrium.mount(element, { theme: 'castle', onRoom: id => showLane(id) });
```

The optional second argument to `update` is `castle` or `ship`. Omitting
it preserves the current theme. Call `scene.disconnect()` on transport
loss and `scene.destroy()` when leaving the page. A disconnected display
keeps the last rooms and shows everyone at rest, with no claim of work,
until a full snapshot arrives. Reduced motion is respected.

## Build a different display

The [version 1 format](FORMAT.md) is independent of this renderer.
Start with `demo.js` and replace the call to `display.update` with a
function that draws the same lanes and agents however you like. To
customize this renderer, change `src/actors.js` for figures and colors,
`src/layout.js` for room sizing or `src/scene.js` for backgrounds and the
room coordinates. Rebuild and reopen the demo after edits.

[MIT license](LICENSE) · [Artwork sources](src/ARTWORK.md)
