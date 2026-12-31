'use strict';
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { daemonPath } = require('./daemon_checkout');

// The seeder reads and then writes in one transaction. SQLite refuses that at once, without waiting, when the running
// service wrote in between. So the service is stopped for it.
async function seedImages(ctx, which) {
  const scratch = ctx.runtime?.fixtureScratch;
  if (!ctx.fixture || !ctx.runtime.fixtureDaemonPort || !scratch || !path.isAbsolute(scratch)
    || !path.basename(scratch).startsWith('pentacle-web-gate-')) throw new Error('images require a disposable web-gate fixture');
  await ctx.killDaemon();
  try {
    return JSON.parse(execFileSync(ctx.python, [daemonPath('test/e2e/lib/seed_web_gate.py'), '--db', path.join(scratch, 'sessions.db'),
      '--blob-root', path.join(scratch, 'blobs'), which], { encoding: 'utf8' }));
  } finally { await ctx.startDaemonSamePort(); }
}

module.exports = { seedImages };
