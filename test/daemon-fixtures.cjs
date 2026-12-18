'use strict';

// The daemon owns the wire fixtures. Resolve only the checkout explicitly
// supplied to the projector, even when a services directory exists locally.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { commit } = require('../config/pentacle-daemon-pin.json');
const paths = (process.env.PYTHONPATH || '').split(path.delimiter);
const [service, services] = paths;
if (paths.length !== 2 || !services || !path.isAbsolute(services) || service !== path.join(services, 'chat-stream-v2') ||
    execFileSync('git', ['-C', service, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== commit) {
  throw new Error('Set PYTHONPATH to the pinned daemon services/chat-stream-v2 and services directories');
}
module.exports = path.join(service, 'tests', 'fixtures');
