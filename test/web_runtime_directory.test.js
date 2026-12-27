'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { withRuntimeDirectory, execWithRuntimeDirectory } = require('./e2e/lib/runtime_directory');

// Exercise the checked-in gate and its runtime helper. Substitute only the
// daemon checkout, service, browser and process boundaries. Keep every
// filesystem effect (including --keep artifacts) under this case's root.
function loadGate(t, failure) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'web-runtime-unit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filename = path.resolve(__dirname, 'e2e/web_gate.js');
  const realRequire = createRequire(filename);
  const chrome = path.join(root, 'synthetic-chrome');
  const prior = path.join(root, 'caller-runtime');
  const reportRoot = path.join(root, 'reports');
  const env = { PENTACLE_RUNTIME_DIR: prior, PENTACLE_CHROME: chrome, PENTACLE_WEB_GATE_REPORT_ROOT: reportRoot };
  const hostDirs = [], historyDirs = [], daemonUrls = [], children = [], navigations = [], drains = [], bootstrap = [];
  const cosmoUrl = 'http://127.0.0.1:42426', modelerUrl = 'http://127.0.0.1:42427';
  const catalog = { root: path.join(root, 'catalog'), specId: 'example__catalog' };
  const lifecycle = { starts: 0, closes: 0, cleanups: 0 };
  let browser, scratch, userDataDir, dashboardConfig, hostedUrl;
  const filesystem = Object.create(fs);
  filesystem.accessSync = target => assert.equal(target, chrome);
  filesystem.rmSync = (target, options) => {
    if (path.basename(target).startsWith('pentacle-web-runtime-')) {
      lifecycle.cleanups++;
      if (failure === 'cleanup') throw new Error('synthetic runtime cleanup failure');
    }
    return fs.rmSync(target, options);
  };
  function observeHost(directory) {
    hostDirs.push(directory);
    assert.equal(path.dirname(directory), root);
    assert.match(path.basename(directory), /^pentacle-web-runtime-/);
    assert.ok(fs.statSync(directory).isDirectory());
    fs.writeFileSync(path.join(directory, 'desktop-runtime.json'), 'synthetic');
  }
  const net = {
    createServer() {
      const s = new EventEmitter();
      s.listen = (port, host, cb) => cb();
      s.address = () => ({ port: 42420 });
      s.close = cb => cb();
      return s;
    },
    connect() {
      const socket = new EventEmitter();
      socket.destroy = () => {};
      queueMicrotask(() => socket.emit('connect'));
      return socket;
    },
  };
  function execFileSync(command, args, options) {
    assert.equal(command, 'synthetic-python');
    if (path.basename(args[0]) === 'own_assistant_bootstrap_gate.py') {
      const directory = options.env.PENTACLE_RUNTIME_DIR;
      bootstrap.push({ directory, exists: fs.statSync(directory).isDirectory(),
        tmux: options.env.TMUX_TMPDIR, browser: options.env.PENTACLE_TEST_BROWSER });
      if (failure === 'bootstrap') throw new Error('synthetic bootstrap failure');
    } else if (args.includes('--issue')) {
      if (failure === 'daemon') throw new Error('synthetic daemon setup failure');
      const auth = path.join(args[1], 'operator-auth');
      fs.mkdirSync(auth);
      fs.writeFileSync(path.join(auth, 'token'), 'synthetic');
      fs.writeFileSync(path.join(auth, 'registry.json'), '{"credentials":[{}]}');
    } else assert.equal(path.basename(args[0]), 'seed_web_gate.py');
    return '';
  }
  function spawn(command, args, options) {
    const child = Object.assign(new EventEmitter(), {
      pid: 42430 + children.length, exitCode: null, signalCode: null,
      stdout: new EventEmitter(), stderr: new EventEmitter(),
      kill(signal) { this.signalCode = signal; this.emit('exit', null, signal); },
    });
    children.push(child);
    if (command === 'synthetic-python') {
      assert.equal(path.basename(args[0]), 'web_gate_daemon.py');
      daemonUrls.push(options.env.PENTACLE_WEB_GATE_COSMO_URL);
      fs.writeSync(options.stdio[1], 'awaiter-resolution: every\n');
    } else if (command === 'synthetic-node') {
      assert.equal(args[0], path.join(__dirname, 'e2e/lib/fixture_host.js'));
      observeHost(options.env.PENTACLE_RUNTIME_DIR);
      const source = fs.readFileSync(args[args.indexOf('--profile') + 1], 'utf8');
      dashboardConfig = JSON.parse(source.slice(source.indexOf('module.exports = ') + 'module.exports = '.length, source.lastIndexOf(';'))).dashboards;
    } else {
      assert.equal(command, chrome);
      assert.equal(options.detached, true);
      browser = child;
      userDataDir = args.find(arg => arg.startsWith('--user-data-dir=')).split('=')[1];
    }
    return child;
  }
  function session(label) {
    return {
      consoleLines: [], async waitFor() {}, close() {},
      async eval() { return { width: 1600, height: 1000 }; },
      async send(method, data) { if (method === 'Page.navigate') navigations.push(data.url); },
      async drainConsole() { drains.push(label); },
      ws: { send(message) {
        assert.equal(JSON.parse(message).method, 'Browser.close');
        browser.exitCode = 0;
        browser.emit('exit', 0, null);
      } },
    };
  }
  const processStub = Object.assign(new EventEmitter(), {
    env, execPath: 'synthetic-node', hrtime: process.hrtime, getuid: () => 1234, umask() {},
    kill(pid, signal) {
      assert.equal(pid, -browser.pid);
      assert.equal(signal, 0);
      assert.equal(browser.exitCode, 0);
      throw Object.assign(new Error('synthetic group exited'), { code: 'ESRCH' });
    },
  });
  async function exerciseHistoryChild(ctx) {
    const source = path.join(__dirname, 'e2e/lib/next_scenarios.js');
    const history = { module: { exports: {} }, __dirname: path.dirname(source), process: processStub,
      require(name) {
        if (name === 'path' || name === 'node:util') return realRequire(name);
        if (name === './next_linked_chat') return {};
        if (name === './runtime_directory') return { execWithRuntimeDirectory };
        if (name === 'node:child_process') return {
          execFile(command, argv, options, done) {
            assert.equal(command, processStub.execPath);
            assert.equal(path.basename(argv[0]), 'next_chat_history_window.cjs');
            assert.equal(options.env.PENTACLE_TEST_BROWSER, chrome);
            const dir = options.env.PENTACLE_RUNTIME_DIR;
            assert.notEqual(dir, prior);
            assert.notEqual(dir, env.PENTACLE_RUNTIME_DIR, 'the history host must not replace its parent marker');
            assert.ok(fs.statSync(dir).isDirectory());
            historyDirs.push(dir);
            done(null, '');
          },
        };
        throw new Error('unexpected history dependency ' + name);
      },
    };
    vm.runInNewContext(fs.readFileSync(source, 'utf8'), history, { filename: source });
    await history.module.exports.chatHistoryWindow(ctx);
  }
  const modules = {
    fs: filesystem, os: { ...os, tmpdir: () => root }, net,
    child_process: { spawn, execFileSync },
    playwright: { chromium: { executablePath: () => chrome } },
    './lib/daemon_checkout': { bind() {}, pin: { commit: 'a'.repeat(40) }, daemonPath: (file = '') => path.join(root, 'daemon', file) },
    './lib/runtime_directory': { withRuntimeDirectory: run => withRuntimeDirectory(run, { env, tempRoot: root, filesystem }) },
    './lib/fake_cosmo_server': { async startFakeCosmo() {
      lifecycle.starts++;
      return { url: cosmoUrl, async close() {
        lifecycle.closes++;
        if (failure === 'cosmo') throw new Error('synthetic fixture cleanup failure');
      } };
    } },
    './lib/hosted_modeler_fixture': { async startHostedModelerFixture(dir) {
      scratch = dir;
      return { url: modelerUrl, async close() {} };
    } },
    './lib/dashboard_catalog_fixture': { buildCatalogFixture(dir, options) {
      assert.equal(dir, scratch);
      hostedUrl = options.hostedUrl;
      return catalog;
    } },
    '../../server': { async main() {
      observeHost(env.PENTACLE_RUNTIME_DIR);
      if (failure === 'setup') throw new Error('synthetic host setup failure');
      return { port: 42421, async close() {} };
    } },
    './lib/local_chrome.cjs': { headlessChromeArgs: () => [], localChromeEnv: () => ({}) },
    './lib/cdp': { connect: async () => session('launch'), sleep: async () => { throw new Error('unexpected wait'); } },
    './lib/real_page_context': { freshPage: async () => ({ session: session('scenario'), async close() {} }) },
    './lib/next_linked_chat': { installLinkedChatFixture() {} },
    './lib/cross_origin_scenario': { REBIND_HOST: 'synthetic.invalid' },
    './lib/web_scenarios': { scenarioBatches: scenarios => [scenarios], SCENARIOS: [['synthetic-restart', async ctx => {
      assert.equal(ctx.modelerFixtureUrl, modelerUrl);
      assert.equal(ctx.catalog.fixture, catalog);
      if (!failure) await exerciseHistoryChild(ctx);
      await ctx.killDaemon();
      await ctx.startDaemonSamePort();
      await ctx.catalog.configure(true); // Restarts the Web host with the catalog enabled.
      if (failure === 'scenario') throw new Error('synthetic scenario failure');
    }]] },
  };
  const context = {
    module: { exports: {} }, __dirname: path.dirname(filename), process: processStub,
    Buffer, setTimeout, clearTimeout, console: { log() {}, error() {} },
    require(name) {
      if (Object.hasOwn(modules, name)) return modules[name];
      if (['path', 'crypto', './lib/daemon_log_tail', './lib/scenario_dispatch'].includes(name)) return realRequire(name);
      throw new Error('unexpected gate dependency ' + name);
    },
  };
  // Expose the CLI entry in this VM only, without running the process.exit wrapper.
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.main = main;', context, { filename });
  const gate = context.module.exports;
  return {
    gate, env, prior, root, reportRoot, processStub, hostDirs, historyDirs, daemonUrls, cosmoUrl,
    lifecycle, children, navigations, drains, bootstrap, catalog, modelerUrl, chrome,
    observed: () => ({ scratch, userDataDir, dashboardConfig, hostedUrl }),
    verdict() {
      const dirs = fs.readdirSync(reportRoot);
      assert.equal(dirs.length, 1);
      return JSON.parse(fs.readFileSync(path.join(reportRoot, dirs[0], 'web_gate/verdict.json')));
    },
  };
}

for (const keep of [false, true]) {
  for (const failure of [null, 'setup', 'scenario', 'cleanup', 'daemon', 'cosmo']) {
    test('Web gate runtime and Household fixture lifecycle, keep=' + keep + ', failure=' + failure, async t => {
      const h = loadGate(t, failure);
      const code = await h.gate.run({ keep, scenarios: ['synthetic-restart'], python: 'synthetic-python',
        timeoutMs: 100, cdpPort: 42422 });
      const verdict = h.verdict();
      const { scratch, userDataDir, dashboardConfig, hostedUrl } = h.observed();
      assert.equal(code, failure ? 1 : 0, JSON.stringify(verdict));
      assert.equal(verdict.status, failure ? 'FAIL' : 'PASS');
      assert.deepEqual(h.lifecycle, { starts: 1, closes: 1, cleanups: 1 });
      assert.equal(h.env.PENTACLE_RUNTIME_DIR, h.prior);
      assert.equal(fs.existsSync(h.prior), false);
      assert.equal(fs.existsSync(scratch), keep);
      assert.equal(verdict.debug_files_retained, keep);
      assert.equal(verdict.fixture_auth_cleanup.registry_removed, !keep || failure === 'daemon');
      assert.equal(verdict.fixture_auth_cleanup.token_removed, !keep || failure === 'daemon');
      for (const child of h.children) assert.ok(child.signalCode !== null || child.exitCode !== null);
      const runtimeDirs = fs.readdirSync(h.root).filter(name => name.startsWith('pentacle-web-runtime-'));
      assert.equal(runtimeDirs.length, failure === 'cleanup' ? 1 : 0);
      if (failure === 'daemon') {
        assert.match(verdict.error, /synthetic daemon setup failure/);
        assert.deepEqual(h.hostDirs, []);
        assert.deepEqual(h.children, []);
        return;
      }
      assert.equal(h.hostDirs.length, failure === 'setup' ? 1 : 2);
      assert.ok(h.hostDirs.every(dir => dir === h.hostDirs[0]));
      assert.notEqual(h.hostDirs[0], h.prior);
      assert.equal(fs.existsSync(h.hostDirs[0]), failure === 'cleanup');
      assert.deepEqual(h.daemonUrls, failure === 'setup' ? [h.cosmoUrl] : [h.cosmoUrl, h.cosmoUrl]);
      if (failure === 'setup') {
        assert.match(verdict.error, /synthetic host setup failure/);
        assert.deepEqual(h.drains, []);
        return;
      }
      assert.equal(fs.existsSync(userDataDir), keep);
      assert.deepEqual(h.navigations, ['about:blank', 'http://127.0.0.1:42421/']);
      assert.deepEqual(h.drains, ['scenario', 'launch']);
      assert.equal(hostedUrl, h.modelerUrl);
      assert.equal(dashboardConfig.catalogSpecId, h.catalog.specId);
      assert.equal(dashboardConfig.catalogRoot, h.catalog.root);
      assert.deepEqual(verdict.failed_scenarios, failure === 'scenario' ? ['synthetic-restart'] : []);
      assert.equal(verdict.chrome_cleanup.normal_close.closed, true);
      if (!failure) {
        assert.ok(h.historyDirs.length > 0);
        assert.ok(h.historyDirs.every(dir => !fs.existsSync(dir)), 'history children cannot leave a runtime behind');
      }
      if (failure === 'cleanup') assert.match(verdict.cleanup_error, /synthetic runtime cleanup failure/);
      if (failure === 'cosmo') assert.match(verdict.cleanup_error, /synthetic fixture cleanup failure/);
    });
  }
}

test('the Web gate refuses an external profile or served URL before starting any fixture', t => {
  const h = loadGate(t);
  for (const option of ['--profile', '--served-url']) {
    assert.throws(() => h.gate.parseArgs([option, 'synthetic']), /unknown argument/);
  }
  assert.equal(h.lifecycle.starts, 0);
});

for (const failure of [null, 'bootstrap']) {
  test('the Web CLI scopes the standalone bootstrap child, failure=' + failure, async t => {
    const h = loadGate(t, failure);
    h.processStub.argv = ['synthetic-node', 'web_gate.js', path.join(h.root, 'daemon'),
      '--python', 'synthetic-python', '--scenario', 'own-assistant-current-app'];
    assert.equal(await h.gate.main(), failure ? 1 : 0);
    assert.equal(h.bootstrap.length, 1);
    const [{ directory, exists, browser, tmux }] = h.bootstrap;
    assert.equal(exists, true);
    assert.equal(browser, h.chrome);
    assert.equal(tmux, directory);
    assert.notEqual(directory, h.prior);
    assert.equal(fs.existsSync(directory), false);
    assert.equal(h.env.PENTACLE_RUNTIME_DIR, h.prior);
    assert.equal(h.lifecycle.starts, 0);
  });
}

test('chained child gate runs in its own owned runtime directory, removed afterwards', async () => {
  const scopeEnv = { PENTACLE_RUNTIME_DIR: '/synthetic/caller-runtime' };
  const seen = [];
  const exec = (command, args, options) => {
    const directory = options.env.PENTACLE_RUNTIME_DIR;
    seen.push({ command, args, directory, exists: fs.statSync(directory).isDirectory(), browser: options.env.PENTACLE_TEST_BROWSER, stdio: options.stdio });
    fs.writeFileSync(path.join(directory, 'desktop-runtime.json'), '{"synthetic":true}');
    return 'synthetic-child-result';
  };
  const result = await execWithRuntimeDirectory(exec, 'synthetic-node', ['synthetic-gate.cjs'],
    { stdio: 'inherit', env: { PENTACLE_TEST_BROWSER: 'synthetic-chrome', PENTACLE_RUNTIME_DIR: '/synthetic/inherited' } }, { env: scopeEnv });
  assert.equal(result, 'synthetic-child-result');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].exists, true);
  assert.ok(path.basename(seen[0].directory).startsWith('pentacle-web-runtime-'));
  assert.notEqual(seen[0].directory, '/synthetic/inherited');
  assert.deepEqual([seen[0].command, seen[0].args, seen[0].browser, seen[0].stdio], ['synthetic-node', ['synthetic-gate.cjs'], 'synthetic-chrome', 'inherit']);
  assert.equal(fs.existsSync(seen[0].directory), false);
  assert.equal(scopeEnv.PENTACLE_RUNTIME_DIR, '/synthetic/caller-runtime');
  await assert.rejects(execWithRuntimeDirectory(() => { throw new Error('synthetic child failure'); }, 'n', [], {}, { env: scopeEnv }), /synthetic child failure/);
  assert.equal(scopeEnv.PENTACLE_RUNTIME_DIR, '/synthetic/caller-runtime');
});
