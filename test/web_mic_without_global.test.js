'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('microphone fixture owns its WebSocket implementation even without a global', () => {
  const root = path.resolve(__dirname, '..');
  const preload = path.join(__dirname, 'fixtures/root_runner/remove_global_websocket.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-mic-test-'));
  const summary = path.join(dir, 'summary.json');
  const env = { ...process.env, NODE_OPTIONS: `--require=${JSON.stringify(preload)}` };
  delete env.NODE_TEST_CONTEXT;
  try {
    const result = spawnSync(process.execPath, [
      'scripts/run-tests.js', '--file-timeout-ms', '5000', '--run-timeout-ms', '20000',
      '--summary-path', summary, 'test/web_mic_adapter.test.js',
    ], { cwd: root, env, encoding: 'utf8', timeout: 30000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(JSON.parse(fs.readFileSync(summary, 'utf8')).files[0].status, 'pass');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
