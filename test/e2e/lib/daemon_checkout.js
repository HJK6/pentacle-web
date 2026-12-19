'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const pin = require('../../../config/pentacle-daemon-pin.json');

let checkout;
function bind(directory) {
  if (!directory) throw new Error('Usage: node test/e2e/web_gate.js <daemon-checkout> [--scenario NAME]');
  const root = fs.realpathSync(directory);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  if (pin.repository !== 'HJK6/pentacle' || !/^[a-f0-9]{40}$/.test(pin.commit)
      || git('rev-parse', '--show-toplevel') !== root || git('rev-parse', 'HEAD') !== pin.commit
      || git('status', '--porcelain', '--', 'services', 'test/e2e/lib', 'scripts/design-library.cjs')) {
    throw new Error('A clean daemon checkout at ' + pin.commit + ' is required');
  }
  checkout = root;
}

function daemonPath(...parts) {
  if (!checkout) throw new Error('No verified daemon checkout');
  return path.join(checkout, ...parts);
}

module.exports = { bind, daemonPath, pin };
