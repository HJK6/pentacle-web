'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Exported releases have no Git metadata. Never pick up an enclosing checkout
// or allow a stale export stamp to override the actual checkout.
function sourceCommit(root = path.join(__dirname, '..')) {
  const sha = (fs.existsSync(path.join(root, '.git'))
    ? execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
    : fs.readFileSync(path.join(root, 'build-sha.txt'), 'utf8')).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected a full web commit');
  return sha;
}

module.exports = { sourceCommit };
