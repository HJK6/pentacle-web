'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openApp, settle } = require('./helpers/next_real_shell');

test('a terminal that cannot attach offers Try again in its own card and leaves the other terminal working', async t => {
  let output;
  const created = [];
  const app = openApp(t, { cc: {
    onPtyData(listener) { output = listener; },
    createPty: async (slot, name) => {
      created.push([slot, name]);
      if (slot === 0) throw new Error('attach failed');
      return 'pane';
    },
  } });
  await settle(); app.open('fixture:a'); app.open('fixture:b'); await settle();
  app.window.TERMINAL_SCRIPT = '/next/terminal-ONE.js';
  app.window.TERMINAL_STYLE = '/next/terminal-ONE.css';
  app.$('[data-pane=chat] [aria-label=Terminal]').click();
  app.$('[data-pane=chat2] [aria-label=Terminal]').click();
  app.finishTerminalLoad();
  await settle();
  assert.deepEqual(created, [[0, 'a'], [1, 'b']]);
  assert.equal(app.$('[data-pane=chat] .terminal').textContent, 'Try again');
  assert.ok(app.$('[data-pane=chat2] .terminal i'), 'the other terminal is mounted');
  assert.equal(app.$('[data-pane=chat2] .terminal').textContent, '');
  assert.equal(typeof output, 'function');
  output(0, 'ignored');
  output(1, 'still connected');
  assert.equal(app.$('[data-pane=chat] .terminal').textContent, 'Try again');
  assert.equal(app.$('[data-pane=chat2] .terminal').textContent, 'still connected');
});
