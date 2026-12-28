'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SCENARIOS, scenarioBatches } = require('./e2e/lib/web_scenarios');

test('the full production browser gate retains its reviewed scenarios and order', () => {
  const expected = fs.readFileSync(path.join(__dirname, 'fixtures/web_scenarios.txt'), 'utf8').trim().split('\n');
  assert.equal(new Set(expected).size, 118);
  assert.deepEqual(SCENARIOS.map(([name]) => name), expected);
  for (const [name, run] of SCENARIOS) assert.equal(typeof run, 'function', name);
});

test('the installed client gets a fresh daemon in full and focused runs', () => {
  const names = SCENARIOS.map(([name]) => name);
  const seam = 'installed-client-seam';
  assert.deepEqual(scenarioBatches([]), [names.filter(name => name !== seam), [seam]]);
  assert.deepEqual(scenarioBatches([seam, 'closed-chat-slot']), [['closed-chat-slot'], [seam]]);
  assert.deepEqual(scenarioBatches([seam]), [[seam]]);
  assert.deepEqual(scenarioBatches(['next-question-answer']), [['next-question-answer']]);
});
