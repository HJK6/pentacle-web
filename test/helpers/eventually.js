'use strict';
const assert = require('node:assert/strict');
const { setTimeout } = require('node:timers'); // The real one, also where a test holds the clock.

// By the clock, not by turns: beside other work a hash or a timer can need many of them.
async function eventually(read, what = String(read)) {
  const end = performance.now() + 3000;
  for (let i = 1; performance.now() < end && !read(); i++) {
    await new Promise(resolve => i % 20 ? setImmediate(resolve) : setTimeout(resolve, 1));
  }
  assert.ok(read(), `Timed out waiting for ${what}`);
  return read();
}

module.exports = { eventually };
