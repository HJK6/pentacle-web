'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const pin = require('../../../config/pentacle-daemon-pin.json');

let checkout;
function bind(directory, expected = pin.commit) {
  checkout = undefined;
  if (!directory) throw new Error('Usage: node test/e2e/web_gate.js <daemon-checkout> [--scenario NAME]');
  const root = fs.realpathSync(directory);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  if (pin.repository !== 'HJK6/pentacle' || !/^[a-f0-9]{40}$/.test(pin.commit)
      || !/^[a-f0-9]{40}$/.test(expected)
      || git('rev-parse', '--show-toplevel') !== root || git('rev-parse', 'HEAD') !== expected
      || git('status', '--porcelain', '--', 'services', 'test/e2e/lib', 'scripts/design-library.cjs', 'tools/bootstrap_assistant.py')) {
    throw new Error('A clean daemon checkout at ' + expected + ' is required');
  }
  checkout = root;
}

function daemonPath(...parts) {
  if (!checkout) throw new Error('No verified daemon checkout');
  return path.join(checkout, ...parts);
}

module.exports = { bind, daemonPath, pin };
