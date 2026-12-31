'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validateDesktopConfig, desktopArgs, parseArgs } = require('../server/index');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-config-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile.js'), credential = path.join(root, 'credential'), file = path.join(root, 'host.json');
  const write = (name, text) => fs.writeFileSync(name, text, { mode: 0o600 });
  write(credential, 'fixture-credential');
  const input = { bind: '127.0.0.1', port: 34567, identity: 'tailscale', allowed_login: 'user@example.test',
    origin: 'https://fixture.example.test', profile, credential };
  const catalogRoot = path.join(root, 'catalog'), designLibraryRoot = path.join(root, 'design');
  fs.mkdirSync(catalogRoot);
  fs.mkdirSync(designLibraryRoot);
  const data = { dashboards: { catalogRoot, designLibraryRoot },
    chatStream: { url: 'ws://127.0.0.1:12345', tokenPath: credential } };
  const config = patch => write(file, JSON.stringify({ ...input, ...patch }));
  const save = patch => write(profile, `module.exports = ${JSON.stringify({ ...data, ...patch })};\n`);
  config(); save();
  const invoke = (...args) => spawnSync(process.execPath, [path.join(__dirname, '../server/index.js'), ...args],
    { env: { PATH: process.env.PATH, HOME: root, PENTACLE_RUNTIME_DIR: root, PENTACLE_DESKTOP_CONFIG: args.includes('--config') ? undefined : file },
      encoding: 'utf8', timeout: 5000 });
  const invalid = () => assert.throws(() => validateDesktopConfig(file), /^Error: desktop configuration invalid$/);
  return { root, input, file, config, save, data, invoke, invalid, write };
}

test('validation supports environment and explicit private descriptors, including operator binding', t => {
  const { input, config, file, invoke } = fixture(t);
  assert.equal(validateDesktopConfig(file).profile, input.profile);
  assert.equal(invoke('--validate-desktop-config').status, 0);
  config({ operator_login: input.allowed_login });
  const { desktopStartup } = require('../server/desktop_config');
  assert.throws(() => desktopStartup(['--config', file], { PENTACLE_DESKTOP_CONFIG: file }));
  assert.throws(() => desktopStartup(['--config', file], { PENTACLE_CONFIG: input.profile }));
  const args = parseArgs(desktopArgs(validateDesktopConfig(file)));
  assert.equal(args.operatorLogin, input.allowed_login);
  assert.deepEqual(args.allowLogins, [input.allowed_login]);
  assert.equal(args.tokenPath, input.credential);
  assert.equal(invoke('--config', file, '--validate-desktop-config').status, 0);
  for (const flags of [['--config'], ['--config', file + '.missing'], ['--config', file, '--config', file],
    ['--profile', input.profile], ['--bind', '0.0.0.0']]) {
    const result = invoke('--validate-desktop-config', ...flags);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    const missing = flags.includes(file + '.missing') ? `: ${file}.missing does not exist` : '';
    assert.equal(result.stderr.trim(), '[desktop] configuration invalid' + missing);
  }
});

test('bad identity, origin, bind or missing inputs fail before listening', t => {
  const { input, root, config, invalid, invoke } = fixture(t);
  for (const patch of [{ port: 0 }, { port: undefined }, { bind: '0.0.0.0' }, { identity: 'none' },
    { allowed_login: '' }, { allowed_login: 'a,b' }, { allowed_login: 'two words' }, { operator_login: 'other' },
    { token_file: input.credential }, { origin: '' }, { origin: 'http://fixture.example.test' },
    { credential: path.join(root, 'missing') }]) {
    config(patch);
    invalid();
  }
  config();
  fs.unlinkSync(input.profile);
  invalid();
  const result = invoke('--config', path.join(root, 'host.json'));
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), `[desktop] configuration invalid: ${input.profile} does not exist`);
});

test('public or linked private inputs are refused, including profile and login token', t => {
  const { input, root, file, config, write, invalid } = fixture(t);
  const login = path.join(root, 'login');
  write(login, 'fixture-login');
  config({ identity: 'token', token_file: login, origin: 'http://127.0.0.1:34567' });
  const args = parseArgs(desktopArgs(validateDesktopConfig(file)));
  assert.equal(args.tokenFile, login);
  assert.equal(args.tokenPath, input.credential);
  for (const path of [file, input.profile, input.credential, login, root]) {
    const mode = fs.statSync(path).mode & 0o777;
    fs.chmodSync(path, mode | 0o044);
    try { invalid(); } finally { fs.chmodSync(path, mode); }
  }
  const alias = path.join(root, 'alias');
  fs.symlinkSync(input.profile, alias);
  config({ profile: alias });
  invalid();
  config({ identity: 'token', token_file: login, origin: 'http://127.0.0.1:34567' });
  write(login, 'fixture-credential');
  invalid();
});

test('malformed, executable and mismatched profiles cannot override validated credentials', t => {
  const { data, input, save, write, invalid, invoke } = fixture(t);
  for (const patch of [{ chatStream: null }, { dashboards: {} },
    { dashboards: { ...data.dashboards, serverModules: [{ id: 'bad', path: 'relative' }] } },
    { dashboards: { ...data.dashboards, catalogRoot: input.credential } },
    { dashboards: { ...data.dashboards, catalogRoot: path.dirname(input.profile) } },
    { dashboards: { ...data.dashboards, designLibraryRoot: path.dirname(input.credential) } },
    { hosts: ['local'] }, { hosts: { local: null } }, { hosts: { remote: { port: 22 } } },
    ...[{ url: 'ws://' }, { url: 'ws://name:pass@localhost' }, { url: 'https://localhost' },
      { token: 'inline' }, { tokenPath: input.profile }, { hosts: 'malformed' }, { hosts: ['a', 'a'] },
      { hosts: [''] }, { hostMap: { local: [] } }, { localHost: true }]
      .map(fields => ({ chatStream: { ...data.chatStream, ...fields } }))]) {
    save(patch);
    invalid();
  }
  write(input.profile, 'module.exports = {}; console.log("synthetic-private-value");');
  invalid();
  const result = invoke();
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), '[desktop] configuration invalid');
});

test('a refused configuration names the reason and one command that helps', t => {
  const { root, input, file, config, invoke } = fixture(t);
  const says = () => {
    const result = invoke('--config', file);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    return result.stderr.trim();
  };
  fs.chmodSync(root, 0o755);
  assert.equal(says(), `[desktop] configuration invalid: other users of this computer can read ${root}. Run: chmod 700 '${root}'`);
  fs.chmodSync(root, 0o700);
  fs.chmodSync(input.credential, 0o644);
  assert.equal(says(), `[desktop] configuration invalid: other users of this computer can read ${input.credential}. Run: chmod 600 '${input.credential}'`);
  fs.chmodSync(input.credential, 0o600);
  config({ profile: path.join(root, 'missing') });
  assert.equal(says(), `[desktop] configuration invalid: ${path.join(root, 'missing')} does not exist`);
  fs.writeFileSync(file, '{ secret-looking text', { mode: 0o600 });
  assert.equal(says(), `[desktop] configuration invalid: ${file} is not valid JSON`);
});
