'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SCENARIOS } = require('./e2e/lib/web_scenarios');

test('the full production browser gate retains its reviewed scenarios and order', () => {
  const expected = fs.readFileSync(path.join(__dirname, 'fixtures/web_scenarios.txt'), 'utf8').trim().split('\n');
  assert.equal(new Set(expected).size, 105);
  assert.deepEqual(SCENARIOS.map(([name]) => name), expected);
  for (const [name, run] of SCENARIOS) assert.equal(typeof run, 'function', name);
});
