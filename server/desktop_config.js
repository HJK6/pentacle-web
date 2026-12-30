'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { withThemeDefaults } = require('../config-loader');
const { validEntries } = require('./private_modules');

function canonicalOrigin(origin) {
  let u;
  try { u = new URL(origin); } catch { throw new Error('invalid --origin: an https origin is required'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.pathname !== '/' || u.origin !== String(origin).replace(/\/$/, '')) {
    throw new Error('invalid --origin: use the bare https origin, e.g. https://host.tailnet.ts.net');
  }
  return u.origin;
}

function check(condition, reason) {
  if (!condition) throw Object.assign(new Error('desktop configuration invalid'), { reason });
}
const quoted = file => `'${file.replaceAll("'", "'\\''")}'`;
const readable = (file, mode) => `other users of this computer can read ${file}. Run: chmod ${mode} ${quoted(file)}`;

function outside(root, target) {
  const rel = path.relative(root, target);
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
}

function publicRoot() {
  const dist = path.resolve(__dirname, '../renderer/dist/web');
  return fs.existsSync(dist) ? fs.realpathSync(dist) : dist;
}

// Keep the release descriptor, profile and both credentials out of the public
// bundle. Read the same descriptor whose ownership and mode we checked.
function privateFile(file, exactMode) {
  check(typeof file === 'string' && path.isAbsolute(file) && file === path.resolve(file));
  check(fs.existsSync(file), `${file} does not exist`);
  const dir = path.dirname(file);
  check(fs.realpathSync(dir) === dir);
  const parent = fs.statSync(dir);
  check(parent.isDirectory() && parent.uid === process.getuid());
  check(!(parent.mode & 0o077), readable(dir, 700));
  check(outside(publicRoot(), file));
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    check(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() && stat.size <= 1024 * 1024);
    check(!(stat.mode & 0o077), readable(file, 600));
    if (exactMode) check((stat.mode & 0o777) === exactMode);
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}

function validateHosts(profile) {
  const isMap = value => value && typeof value === 'object' && !Array.isArray(value);
  const id = value => typeof value === 'string' && /^[^\s/\\]+$/.test(value);
  const { hosts, localHost, hostMap } = profile.chatStream;
  if (hosts !== undefined) {
    check(Array.isArray(hosts) && hosts.length && hosts.every(id) && new Set(hosts).size === hosts.length);
  }
  if (localHost !== undefined) check(id(localHost));
  if (profile.localHostId !== undefined) check(id(profile.localHostId));
  if (hostMap !== undefined) check(isMap(hostMap) && Object.entries(hostMap).every(([k, v]) => id(k) && id(v)));
  if (profile.hosts !== undefined) {
    check(isMap(profile.hosts));
    for (const [name, host] of Object.entries(profile.hosts)) {
      check(id(name) && isMap(host));
      if (host.kind !== 'local' || host.host !== undefined) check(id(host.host));
      if (host.port !== undefined) check(Number.isInteger(host.port) && host.port >= 1 && host.port <= 65535);
    }
  }
}

function readDesktopConfig(configPath) {
  let config;
  const written = privateFile(configPath);
  try { config = JSON.parse(written); } catch { check(false, `${configPath} is not valid JSON`); }
  check(['127.0.0.1', '::1'].includes(config.bind) && Number.isInteger(config.port) && config.port >= 1 && config.port <= 65535);
  const credential = privateFile(config.credential, 0o600).trim();
  check(credential);
  let token, tokenOrigin;
  if (config.identity === 'tailscale') {
    const login = config.allowed_login;
    check(typeof login === 'string' && /^[!-~]+$/.test(login) && !/^-|,/.test(login));
    check(config.operator_login === undefined || config.operator_login === login);
    check(config.token_file === undefined && typeof config.origin === 'string');
    canonicalOrigin(config.origin);
  } else {
    check(config.identity === 'token' && config.operator_login === undefined);
    token = privateFile(config.token_file).trim();
    check(token && token !== credential);
    const host = config.bind === '::1' ? '[::1]' : config.bind;
    tokenOrigin = new URL(`http://${host}:${config.port}`).origin;
    check(config.origin === undefined || config.origin === tokenOrigin);
  }

  // Parse data only, once. Never execute a profile as JS or re-open it after
  // validation. Its literal wrapper is the existing desktop release format.
  const match = /^module\.exports = ([\s\S]*);\s*$/.exec(privateFile(config.profile));
  check(match);
  const profile = JSON.parse(match[1]);
  const stream = profile.chatStream;
  check(typeof stream?.url === 'string' && /^wss?:\/\/[^/\s]/.test(stream.url));
  const url = new URL(stream.url);
  check(!url.username && !url.password && !url.hash && !url.search && !/[\s\\]/.test(stream.url));
  check(stream.tokenPath === config.credential && !Object.hasOwn(stream, 'token'));
  validateHosts(profile);
  const inputs = [configPath, config.profile, config.credential];
  if (token) inputs.push(config.token_file);
  check(new Set(inputs).size === inputs.length);
  const modules = profile.dashboards?.serverModules;
  if (modules !== undefined) {
    check(Array.isArray(modules) && validEntries(modules, () => {}).length === modules.length);
    const reserved = new Set(inputs);
    for (const entry of modules) {
      const file = fs.realpathSync(entry.path);
      const stat = fs.statSync(file);
      check(!reserved.has(file) && outside(publicRoot(), file) && stat.isFile() && !(stat.mode & 0o022));
      inputs.push(file);
    }
  }
  // Never place a credential, profile or module in a tree served by an
  // asset route. Compare resolved paths so directory aliases cannot hide it.
  for (const root of [profile.dashboards.catalogRoot, profile.dashboards.designLibraryRoot]) {
    check(typeof root === 'string' && path.isAbsolute(root) && fs.statSync(root).isDirectory());
    const real = fs.realpathSync(root);
    check(outside(publicRoot(), real) && inputs.every(file => outside(real, file)));
    fs.accessSync(real, fs.constants.R_OK | fs.constants.X_OK);
  }
  return { config, profile: withThemeDefaults(profile, path.resolve(__dirname, '..')), token, tokenOrigin };
}

function checkedInputs(configPath) {
  try { return readDesktopConfig(configPath); }
  catch (error) { throw Object.assign(new Error('desktop configuration invalid'), { reason: error?.reason }); }
}

function validateDesktopConfig(configPath) {
  return checkedInputs(configPath).config;
}

function desktopArgs(config) {
  const args = ['--profile', config.profile, '--token-path', config.credential, '--auth', config.identity,
    '--bind', config.bind, '--port', String(config.port)];
  if (config.identity === 'tailscale') {
    args.push('--allow-login', config.allowed_login, '--origin', config.origin);
    if (config.operator_login !== undefined) args.push('--operator-login', config.operator_login);
  } else args.push('--token-file', config.token_file);
  return args;
}

function desktopStartup(argv, env) {
  let file;
  let validate = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--validate-desktop-config' && !validate) validate = true;
    else if (argv[i] === '--config' && file === undefined && argv[i + 1]) file = argv[++i];
    else check(false);
  }
  check(!env.PENTACLE_CONFIG && !(file && env.PENTACLE_DESKTOP_CONFIG));
  const inputs = checkedInputs(file ?? env.PENTACLE_DESKTOP_CONFIG);
  return { validate, ...inputs };
}

module.exports = { canonicalOrigin, validateDesktopConfig, desktopArgs, desktopStartup };
