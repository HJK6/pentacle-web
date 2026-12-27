const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const rendererDir = path.join(__dirname, '..', 'renderer');

function rendererJsFiles(dir = rendererDir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'vendor' || e.name === 'node_modules' || e.name === 'dist') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...rendererJsFiles(full));
    else if (e.isFile() && e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// A native dialog CALL: alert|confirm|prompt immediately followed by `(`, with a
// non-identifier boundary before it (so `window.alert(` and bare `alert(` both
// match, while identifiers like `isSystemHelperPrompt(` — capital P — and
// `confirmButton(` do not).
const NATIVE_DIALOG_CALL = /(^|[^\w$])(alert|confirm|prompt)\s*\(/;

test('no native dialog calls (alert/confirm/prompt) anywhere in renderer/**/*.js', () => {
  const offenders = [];
  for (const file of rendererJsFiles()) {
    const src = fs.readFileSync(file, 'utf8');
    src.split(/\r?\n/).forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, ''); // ignore line comments
      if (NATIVE_DIALOG_CALL.test(code)) {
        offenders.push(`${path.relative(rendererDir, file)}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(
    offenders, [],
    'Use in-page notices for feedback instead of native dialogs.\n' + offenders.join('\n'),
  );
});
