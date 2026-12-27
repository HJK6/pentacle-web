#!/usr/bin/env python3
"""In-place switch, failure and executable put-back with synthetic inputs."""
from contextlib import contextmanager
import importlib.util
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import socket
import socketserver
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import uuid

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT/'scripts/desktop-release.py'
spec = importlib.util.spec_from_file_location('release', SCRIPT)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
HOSTED = os.getenv('RUNNER_ENVIRONMENT') == 'github-hosted' and os.getenv('GITHUB_ACTIONS') == 'true'
OLD = 'a' * 40
NEW = 'b' * 40
UPGRADE = 'c' * 40


def write(file, data, mode=0o600):
    file.write_text(data)
    file.chmod(mode)


def fixture_config(root):
    return dict(label='example.rehearsal.' + uuid.uuid4().hex, release_root=str(root/'releases'),
                node=shutil.which('node'), npm=shutil.which('npm'), lsof=shutil.which('lsof'),
                tailscale=str(root/'status'), launchctl=str(root/'launchctl'), plist=str(root/'web.plist'),
                bind='127.0.0.1', port=12345, https_port=443, origin='https://example.test',
                identity='tailscale', allowed_login='fixture@example.test', operator_login='fixture@example.test',
                probe_stream='local:release-probe', legacy_profile=str(root/'legacy/legacy.js'),
                profile=str(root/'profile.js'), credential=str(root/'credential'))


def fixture_equivalence(root, *, from_env=False, synthetic_profile=None):
    (root/'legacy').mkdir(mode=0o700)
    write(root/'legacy/legacy.js', synthetic_profile or "throw new Error('legacy profile was evaluated');\n",
          0o600 if from_env else 0o444)
    if not from_env:
        (root/'legacy').chmod(0o555)
    write_equivalence(root, root)


def write_equivalence(root, transaction):
    paths = dict(config=transaction/'host.json', profile=root/'profile.js',
                 legacy_profile=root/'legacy/legacy.js', credential=root/'credential')
    values = {key: release.digest(path.read_bytes()) for key, path in paths.items()}
    write(transaction/'equivalence.json', json.dumps({'sha256': values, 'settings_verified': True,
                                                       'boards_verified': True, 'credential_verified': True}))


def old_descriptor(config, extra=None):
    app = release.app_path(config, OLD)
    return {'Label': config['label'], 'RunAtLoad': True, 'WorkingDirectory': str(app),
            'ProgramArguments': [config['node'], str(app/'server'), '--profile', config['legacy_profile'],
                                 '--auth', 'tailscale', '--allow-login', config['allowed_login'],
                                 '--operator-login', config['operator_login'], '--origin', config['origin'],
                                 '--bind', config['bind'], '--port', str(config['port'])], **(extra or {})}


def environment_descriptor(config, env):
    app = release.app_path(config, OLD)
    return {'Label': config['label'], 'RunAtLoad': True, 'WorkingDirectory': str(app),
            'ProgramArguments': [config['node'], str(app/'server'), '--bind', config['bind'],
                                 '--port', str(config['port']), '--auth', 'tailscale',
                                 '--allow-login', config['allowed_login'], '--origin', config['origin'],
                                 '--operator-login', config['operator_login']],
            'EnvironmentVariables': {**env, 'PENTACLE_CONFIG': config['legacy_profile']}}


def printed(config, plist, pid):
    env = ''.join(f'\t{key} => {value}\n' for key, value in plist.get('EnvironmentVariables', {}).items())
    return ('path = ' + config['plist'] + '\nworking directory = ' + plist['WorkingDirectory']
            + '\narguments = {\n' + '\n'.join(plist['ProgramArguments']) + '\n}\nenvironment = {\n'
            + env + '}\npid = ' + str(pid) + '\n')


@contextmanager
def linux_jobs(root, config):
    # Linux has no login domain. Keep child ownership and reaping in this process.
    process = None
    loaded = None
    address = str(root/'manager')
    write(root/'launchctl', f'''#!{sys.executable}
import json, socket, sys
with socket.socket(socket.AF_UNIX) as s:
    s.connect({address!r})
    s.sendall(json.dumps(sys.argv[1:]).encode() + b"\\n")
    code, reply = json.loads(s.makefile().readline())
    if code == 113:
        print('Could not find service "{config["label"]}" in fixture domain', file=sys.stderr)
    else:
        print(reply, end="")
    sys.exit(code)
''', 0o700)

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            nonlocal process, loaded
            args = json.loads(self.rfile.readline())
            target = release.job_target(config)
            result = (9, '')
            if args == ['print', target]:
                result = (0, printed(config, loaded, process.pid)) if process and process.poll() is None else (113, '')
            elif args == ['bootout', target] and process:
                process.terminate()
                process.wait(timeout=10)
                process = None
                result = (0, '')
            elif args == ['bootstrap', target.rsplit('/', 1)[0], config['plist']] and not process:
                loaded = plistlib.loads(Path(config['plist']).read_bytes())
                with open(loaded['StandardOutPath'], 'ab') as output:
                    process = subprocess.Popen(loaded['ProgramArguments'], cwd=loaded['WorkingDirectory'],
                                               env=loaded['EnvironmentVariables'], stdout=output)
                result = (0, '')
            self.wfile.write(json.dumps(result).encode() + b'\n')

    with socketserver.UnixStreamServer(address, Handler) as manager:
        worker = threading.Thread(target=manager.serve_forever, daemon=True)
        worker.start()
        try:
            yield
        finally:
            manager.shutdown()
            worker.join()
            if process:
                process.terminate()
                process.wait(timeout=10)


@contextmanager
def disposable_job(config, raw):
    target = release.job_target(config)
    assert release.job(config, raw, time.monotonic() + 10) is None
    assert release.listener(config, time.monotonic() + 10) is None
    try:
        release.start(config, raw, None)
        yield
    finally:
        current = release.checked_plist(config)[0]
        active, _ = release.observe(config, current, time.monotonic() + 10)
        if active:
            release.stop(config, current, active['pid'])
        assert release.listener(config, time.monotonic() + 10) is None
        assert release.run([config['launchctl'], 'print', target]).returncode == 113


def local_candidate(app):
    # Local uncommitted loopback exercise. The hosted path builds a full git archive.
    for directory in ['server', 'main', 'lib', 'config', 'node_modules', 'pentacle-chat-core',
                      'renderer/dashboards', 'renderer/dist/web']:
        shutil.copytree(ROOT/directory, app/directory, symlinks=True)
    (app/'scripts').mkdir()
    for file in ['renderer/assistant_role.js', 'package.json', 'config-loader.js', 'pentacle.config.example.js',
                 'scripts/desktop-probe.cjs', 'scripts/desktop-release.py', 'scripts/desktop-pty.cjs']:
        shutil.copy2(ROOT/file, app/file)
    (app/'build-sha.txt').write_text(NEW)
    stamp = app/'renderer/dist/web/build-commit.json'
    stamp.write_text(json.dumps({**json.loads(stamp.read_text()), 'build_commit': NEW}))
    return freeze_candidate(app, NEW)


def freeze_candidate(app, sha):
    dist = app/'renderer/dist/web'
    manifest = {path.relative_to(dist).as_posix(): release.digest(path.read_bytes())
                for path in sorted(dist.rglob('*')) if path.is_file()}
    write(app.parent/'asset-manifest.json', json.dumps(manifest, sort_keys=True))
    release.freeze_release(app.parent)
    return {'sha': sha, 'tree': release.release_digest(app), 'bundle': manifest['next/bundle.js']}


def synthetic_copy(app, target, sha, marker):
    # Reuse the installed dependencies, but give each fixture distinct served bytes.
    shutil.copytree(app, target, symlinks=True)
    for base, _, _ in os.walk(target):
        Path(base).chmod(0o700)
    for item in ['build-sha.txt', 'renderer/dist/web/build-commit.json', 'renderer/dist/web/next/bundle.js',
                 'renderer/dist/web/next/index.html']:
        (target/item).chmod(0o600)
    (target/'build-sha.txt').write_text(sha + '\n')
    dist = target/'renderer/dist/web'
    stamp = dist/'build-commit.json'
    stamp.write_text(json.dumps({**json.loads(stamp.read_text()), 'build_commit': sha}))
    with (dist/'next/bundle.js').open('a') as bundle:
        bundle.write(f'\n// {marker} synthetic build\n')
    with (dist/'next/index.html').open('a') as entry:
        entry.write(f'\n<!--{marker}-->')


def synthetic_previous(app, old):
    # Distinct entry, bundle, build id, SHA and legacy CLI. Both hosts speak to
    # the same isolated daemon. No old production package is required in CI.
    synthetic_copy(app, old, OLD, 'previous')
    (old/'server/index.js').chmod(0o600)
    (old/'server/index.js').rename(old/'server/host.js')
    # Let bootout return while the owned process still holds its listener.
    write(old/'server/index.js', "process.once('SIGTERM', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900));\n"
          "const args = process.argv.slice(2), legacy = process.env.PENTACLE_CONFIG;\n"
          "if (!legacy || args.length !== 12 || args.includes('--profile')) process.exit(1);\n"
          "require('./host').main([...args, '--profile', legacy]);\n")
    release.freeze_release(old.parent)


@contextmanager
def fixture(root, config, env):
    # An ephemeral local CA, with validation still enabled on every HTTPS and WSS request.
    write(root/'tls.cnf', '[req]\ndistinguished_name=dn\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\n')
    release.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
                 '-config', root/'tls.cnf', '-extensions', 'ext', '-keyout', root/'key', '-out', root/'cert'], check=True)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        config['port'] = sock.getsockname()[1]
    proc = subprocess.Popen([config['node'], ROOT/'scripts/desktop-rehearsal.cjs', root, str(config['port'])],
                            env=env, stdout=subprocess.PIPE, text=True)
    try:
        import select
        if not select.select([proc.stdout], [], [], 20)[0]:
            raise RuntimeError('fixture startup timeout')
        ports = json.loads(proc.stdout.readline())
        config.update(https_port=ports['proxy'], origin='https://127.0.0.1:' + str(ports['proxy']))
        authority = '127.0.0.1:' + str(ports['proxy'])
        status = {'TCP': {str(ports['proxy']): {'HTTPS': True}},
                  'Web': {authority: {'Handlers': {'/': {'Proxy': 'http://127.0.0.1:' + str(config['port'])}}}}}
        write(root/'status', f'''#!{sys.executable}
import sys
if sys.argv[1:] == ['serve','status','--json']: print({json.dumps(status)!r})
elif sys.argv[1:] == ['status','--json']: print('{{"Self":{{"TailscaleIPs":["' + '.'.join(map(str, [100,64,0,1])) + '"]}}}}')
else: sys.exit(9)
''', 0o700)
        board = root/'catalog/v1/web/board.js'
        board.parent.mkdir(parents=True)
        write(board, (ROOT/'scripts/rehearsal-board.js').read_text())
        write(root/'catalog/v1/catalog.json', json.dumps({'catalog_version': 'v1', 'schema_version': 1,
            'package': {'repo': 'fixture', 'commit': 'd' * 40}, 'requires': {'host_api': 1},
            'boards': [{'id': 'fixture', 'name': 'Fixture', 'kind': 'web-adapter',
                        'web': {'script': 'web/board.js', 'sha256': release.digest(board.read_bytes())}}]}))
        write(root/'credential', 'fixture-only')
        profile = {'appName': 'Fixture', 'features': {'chatUi': True}, 'hosts': {'local': {'kind': 'local'}},
                   'agents': {}, 'dashboards': {'catalogSpecId': 'fixture__catalog',
                       'catalogRoot': str(root/'catalog'), 'designLibraryRoot': str(root/'design')},
                   'chatStream': {'url': 'ws://127.0.0.1:' + str(ports['daemon']), 'localHost': 'local',
                                  'hosts': ['local'], 'tokenPath': config['credential']}}
        write(root/'profile.js', 'module.exports = ' + json.dumps(profile) + ';\n')
        yield ports
    finally:
        proc.terminate()
        proc.wait(timeout=10)
        proc.stdout.close()


@contextmanager
def open_browser(root, config, env, proxy, sha):
    """Keep one isolated document open while the owned job changes under it."""
    import select
    browser_env = dict(env)
    for key in ('PLAYWRIGHT_BROWSERS_PATH', 'PENTACLE_CHROME'):
        if os.environ.get(key):
            browser_env[key] = os.environ[key]
    with subprocess.Popen([config['node'], ROOT/'scripts/rehearsal-reconnect.cjs', root, str(proxy), sha],
                          env=browser_env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as browser:
        def checkpoint(phase):
            browser.stdin.write(phase + '\n')
            browser.stdin.flush()
            if not select.select([browser.stdout], [], [], 75 if phase in ('initial', 'switched', 'restored') else 45)[0] or browser.stdout.readline() != 'ok\n':
                raise RuntimeError('open browser failed at ' + phase)

        try:
            yield checkpoint
        finally:
            browser.stdin.close()
            try:
                status = browser.wait(timeout=15)
            except subprocess.TimeoutExpired:
                browser.kill()
                browser.wait()
                raise RuntimeError('browser helper cleanup timed out') from None
            if status and sys.exc_info()[0] is None:
                raise RuntimeError('browser helper cleanup failed')


def rehearse(root, *, archive, native):
    from contextlib import nullcontext
    config = fixture_config(root)
    if native:
        config.update(launchctl='/bin/launchctl', lsof='/usr/sbin/lsof')
    for name in ('home', 'tmp', 'runtime', 'memory', 'releases'):
        (root/name).mkdir(mode=0o700)
    env = {'PATH': os.environ['PATH'], 'HOME': str(root/'home'), 'TMPDIR': str(root/'tmp'),
           'TMUX_TMPDIR': str(root/'tmp'), 'PENTACLE_RUNTIME_DIR': str(root/'runtime'),
           'PENTACLE_MEMORY_ROOT': str(root/'memory'), 'NODE_EXTRA_CA_CERTS': str(root/'cert')}
    file = root/'host.json'

    def invoke(*args, fail=False):
        result = release.run(args, env=env, timeout=500)
        if (result.returncode != 0) != fail:
            raise AssertionError(result.stderr.decode())
        return result

    def state(directory=root):
        return json.loads((directory/'transaction.json').read_text())

    def fail_readback(script, path):
        write(root/'fail-readback', 'corrupt one response')
        failure = invoke(sys.executable, script, 'verify', path, fail=True)
        assert b'previous release restored' in failure.stderr and state(path.parent)['phase'] == 'restored'
        assert not (root/'fail-readback').exists()

    def terminal():
        session = 'release-' + uuid.uuid4().hex
        invoke('tmux', '-f', '/dev/null', 'new-session', '-d', '-s', session, '/bin/sh')
        try:
            invoke('tmux', 'set-option', '-g', 'status', 'off')
            invoke(config['node'], app/'scripts/desktop-pty.cjs', config['origin'], session)
            assert release.run(['tmux', 'has-session', '-t', '=' + session], env=env).returncode != 0
        finally:
            release.run(['tmux', 'kill-server'], env=env)
            assert release.run(['tmux', 'list-sessions'], env=env).returncode != 0

    def local_roundtrip(script, preimage, sha, old_bundle, new_bundle):
        # Exercise the same protected host without any session or stream for the release tool.
        directory = root/'local'
        directory.mkdir(mode=0o700)
        target = directory/'host.json'
        write(target, json.dumps(dict(config, readback='local', probe_stream=None)))
        write_equivalence(root, directory)
        write(directory/'staged.json', (root/'staged.json').read_text())
        def check_start(action):
            offset = output.stat().st_size
            invoke(sys.executable, script, action, target)
            current = state(directory)['journal'][-1]['receipt']
            with output.open('rb') as stream:
                stream.seek(offset)
                lines = stream.read().splitlines()
            prefix = b'[desktop] startup '
            records = [json.loads(line[len(prefix):]) for line in lines if line.startswith(prefix)]
            assert len(records) == 1
            record = records[0]
            assert record['pid'] == current['pid'] and record['startup'] == current['startup']
            assert record['started'] <= record['utc']
            assert all(record[k] == 0 for k in ('accepted', 'closed', 'refused', 'errors'))

        invoke(sys.executable, script, 'prepare', target, OLD, sha)
        check_start('switch')
        check_start('restart')
        invoke(sys.executable, script, 'verify', target)
        invoke(directory/'put-back')
        transaction = state(directory)
        assert transaction['phase'] == 'restored' and release.checked_plist(config) == preimage
        receipts = [transaction['before']] + [entry['receipt'] for entry in transaction['journal']
                                              if entry['phase'] in ('active', 'restored')]
        assert receipts[0]['bundle'] == receipts[-1]['bundle'] == old_bundle
        assert len(receipts) >= 4 and all(row['bundle'] == new_bundle for row in receipts[1:-1])
        for receipt in receipts:
            assert receipt['readback'] == 'local' and receipt['refused'] is True
            assert 'transcript' not in receipt and 'welcome' not in receipt
        return transaction['journal']

    def repeat_upgrade(first, restarted):
        # A fresh transaction must leave the original host config and recovery path intact.
        directory = root/'upgrade'
        directory.mkdir(mode=0o700)
        path = directory/'host.json'
        write(path, file.read_text())
        write_equivalence(root, directory)
        target = release.app_path(config, UPGRADE)
        synthetic_copy(app, target, UPGRADE, 'upgrade')
        staged = freeze_candidate(target, UPGRADE)
        write(directory/'staged.json', json.dumps(staged))
        script = target/'scripts/desktop-release.py'
        prior = release.checked_plist(config)
        expected = plistlib.loads(prior[0])
        assert expected['ProgramArguments'] == [config['node'], str(app/'server'), '--config', str(file)]
        expected['WorkingDirectory'] = str(target)
        expected['ProgramArguments'][1] = str(target/'server')

        invoke(sys.executable, script, 'prepare', path, sha, UPGRADE)
        baseline = state(directory)['before']
        identity = ('release_sha', 'build_id', 'bundle', 'entry', 'assets', 'plist', 'transcript', 'daemon')
        assert baseline['pid'] == restarted['pid'] and baseline['release_sha'] == sha
        assert all(baseline[key] == restarted[key] == first[key] for key in identity)
        invoke(sys.executable, script, 'switch', path)
        raw, mode = release.checked_plist(config)
        assert plistlib.loads(raw) == expected and mode == prior[1]
        invoke(sys.executable, script, 'verify', path)
        switched, verified = [row['receipt'] for row in state(directory)['journal'] if row['phase'] == 'active']
        assert verified['pid'] == switched['pid'] != baseline['pid']
        assert all(verified[key] == switched[key] for key in identity)
        assert verified['release_sha'] == UPGRADE and verified['bundle'] == staged['bundle']
        assert all(verified[key] != baseline[key] for key in ('build_id', 'bundle', 'entry', 'assets'))
        assert verified['daemon'] == baseline['daemon'] and verified['transcript'] == baseline['transcript']
        terminal()

        fail_readback(script, path)
        transaction = state(directory)
        restored = transaction['journal'][-1]['receipt']
        assert release.checked_plist(config) == prior
        assert restored['pid'] not in (verified['pid'], baseline['pid'])
        assert all(restored[key] == baseline[key] for key in identity)
        assert transaction['fingerprints'] == release.load_config(path)[1]
        assert transaction['installed'] == release.load_config(file)[1]
        # Retrying this transaction's put-back must leave the recovered job in place.
        invoke(directory/'put-back')
        retried = state(directory)
        assert len(retried['journal']) > len(transaction['journal'])
        retry = retried['journal'][-1]
        assert retry['phase'] == 'restored' and retry['receipt']['pid'] == restored['pid']
        assert all(retry['receipt'][key] == baseline[key] for key in identity)
        assert release.checked_plist(config) == prior
        terminal()
        return retried, verified

    with fixture(root, config, env) as ports:
        write(file, json.dumps(config))
        # Two independent profile files reference one disposable daemon credential.
        fixture_equivalence(root, from_env=True, synthetic_profile=(root/'profile.js').read_text())
        credential = Path(config['credential'])
        original = credential.stat()
        legacy = release.legacy_fingerprint(config['legacy_profile'])
        sha = subprocess.check_output(['git', '-C', ROOT, 'rev-parse', 'HEAD'], text=True).strip() if archive else NEW
        app = release.app_path(config, sha)
        if archive:
            invoke(sys.executable, SCRIPT, 'stage', file, ROOT, sha)
        else:
            write(root/'staged.json', json.dumps(local_candidate(app)))
        assert (app/'build-sha.txt').read_text().strip() == sha
        invoke(config['node'], app/'scripts/desktop-pty.cjs')
        synthetic_previous(app, release.app_path(config, OLD))
        output = root/'host.log'
        write(output, '')
        descriptor = environment_descriptor(config, env)
        descriptor['StandardOutPath'] = str(output)
        old = plistlib.dumps(descriptor, fmt=plistlib.FMT_BINARY)
        Path(config['plist']).write_bytes(old)
        preimage = release.checked_plist(config)
        with nullcontext() if native else linux_jobs(root, config):
            with disposable_job(config, old), open_browser(root, config, env, ports['proxy'], sha) as checkpoint:
                script = app/'scripts/desktop-release.py'
                mismatch = root/'mismatch.json'
                write(mismatch, json.dumps({**config, 'credential': str(root/'different')}))
                refused = invoke(sys.executable, script, 'prepare', mismatch, OLD, sha, fail=True)
                assert b'profile credential mismatch' in refused.stderr
                assert not (root/'transaction.json').exists() and release.checked_plist(config) == preimage
                invoke(sys.executable, script, 'prepare', file, OLD, sha)
                checkpoint('initial')
                assert (root/'browser-route').read_text() == 'changes'
                before = state()['before']
                terminal()
                invoke(sys.executable, script, 'switch', file)
                checkpoint('switched')
                first = state()['journal'][-1]['receipt']
                active = plistlib.loads(Path(config['plist']).read_bytes())
                assert active['EnvironmentVariables'] == env
                assert active['ProgramArguments'] == [config['node'], str(app/'server'), '--config', str(file)]
                assert first['pid'] != before['pid'] and first['bundle'] != before['bundle']
                assert first['build_id'] != before['build_id'] and first['release_sha'] == sha
                terminal()
                invoke(sys.executable, script, 'restart', file)
                initial = state()
                checkpoint('restarted')
                restarted = initial['journal'][-1]['receipt']
                assert restarted['pid'] != first['pid'] and restarted['bundle'] == first['bundle']
                terminal()
                upgrade, verified = repeat_upgrade(first, restarted)
                assert state() == initial
                fail_readback(script, file)
                checkpoint('restored')
                assert release.checked_plist(config) == preimage
                terminal()
                # Prove the executable also restores an active candidate on its own.
                (root/'transaction.json').rename(root/'failed-transaction.json')
                (root/'put-back').rename(root/'first-put-back')
                invoke(sys.executable, script, 'prepare', file, OLD, sha)
                invoke(sys.executable, script, 'switch', file)
                invoke(root/'put-back')
                assert release.checked_plist(config) == preimage and state()['phase'] == 'restored'
                assert release.legacy_fingerprint(config['legacy_profile']) == legacy
                assert os.path.samestat(original, credential.stat()) and original.st_ctime_ns == credential.stat().st_ctime_ns
                terminal()
                previous = json.loads((root/'failed-transaction.json').read_text())
                journal = (initial['journal'] + upgrade['journal'] +
                           previous['journal'][len(initial['journal']):] + state()['journal'])
                timings = [{row['phase']: row['elapsed_ms']} for row in journal if 'elapsed_ms' in row]
                for transaction in (previous, state()):
                    restored = transaction['journal'][-1]['receipt']
                    active_pids = [row['receipt']['pid'] for row in transaction['journal'] if row['phase'] == 'active']
                    assert active_pids and restored['pid'] not in active_pids
                    assert restored['bundle'] == before['bundle'] and restored['entry'] == before['entry']
                    assert restored['transcript'] == before['transcript'] and restored['daemon'] == before['daemon']
                    assert transaction['fingerprints'] == release.load_config(file)[1]
                local = local_roundtrip(script, preimage, sha, before['bundle'], first['bundle'])
                timings.extend({row['phase']: row['elapsed_ms']} for row in local if 'elapsed_ms' in row)
    for port in [ports['proxy'], ports['daemon'], config['port']]:
        with socket.socket() as check:
            assert check.connect_ex(('127.0.0.1', port)) != 0
    print(json.dumps({'sha': sha, 'native': native, 'archive': archive, 'before': before['build_id'],
                      'after': first['build_id'], 'bundle': first['bundle'], 'wait_ms': timings,
                      'repeat_upgrade': True, 'repeat_failure_restored': True,
                      'upgrade_sha': verified['release_sha'], 'upgrade_build': verified['build_id'],
                      'upgrade_bundle': verified['bundle'], 'upgrade_restored': upgrade['journal'][-1]['receipt']['build_id'],
                      'listener_deadline_seconds': release.LISTENER_SECONDS, 'exit_deadline_seconds': release.JOB_EXIT_SECONDS,
                      'startup_verified': True, 'browser_route': True, 'browser_history': True, 'send_reply': True, 'board_mount': True, 'restored_reload': True,
                      'local_roundtrip': True, 'credential_reused': True, 'mismatch_refused': True, 'browser_reconnected': True,
                      'legacy_environment': True, 'profile_unchanged': True, 'stamp': True,
                      'native_pty': True, 'web_pty': True, 'restart': True, 'failed_readback_restored': True,
                      'put_back_restored': True, 'transcript_unchanged': True, 'daemon_unchanged': True, 'cleanup': True}))


def disposable(*, archive, native):
    with tempfile.TemporaryDirectory(dir='/private/tmp' if native else None) as scratch:
        root = Path(scratch).resolve()
        try:
            rehearse(root, archive=archive, native=native)
        finally:
            for base, _, _ in os.walk(root/'releases'):
                Path(base).chmod(0o700)


class SafetyChecks(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir=os.path.realpath(tempfile.gettempdir()))
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.config = fixture_config(self.root)
        self.path = self.root/'host.json'
        self.plist = old_descriptor(self.config)
        self.raw = plistlib.dumps(self.plist)
        write(self.path, json.dumps(self.config))
        write(self.root/'credential', 'synthetic')
        self.profile = self.root/'profile.js'
        (self.root/'catalog').mkdir()
        (self.root/'design').mkdir()
        self.data = {'chatStream': {'url': 'ws://127.0.0.1:12345', 'tokenPath': self.config['credential']},
                     'dashboards': {'catalogRoot': str(self.root/'catalog'), 'designLibraryRoot': str(self.root/'design')}}
        write(self.profile, 'module.exports = ' + json.dumps(self.data) + ';\n')

        fixture_equivalence(self.root)
        self.addCleanup((self.root/'legacy').chmod, 0o700)

    def local_receipt(self, *, alive=True, refused=True, raw=None):
        raw = raw or self.raw
        config = dict(self.config, readback='local', probe_stream=None)
        evidence = dict(ok=True, release_sha=OLD, readback='local', refused=refused,
                        assets='a' * 64, bundle='b' * 64, entry='c' * 64, proxy='d' * 64,
                        build_id='e' * 16, startup='f' * 64)
        with patch.object(release, 'observe', return_value=({'pid': 123}, 123)), \
             patch.object(release, 'process_alive', return_value=alive), \
             patch.object(release, 'checked_plist', return_value=(raw, 0o600)), \
             patch.object(release, 'run', return_value=self.result(output=json.dumps(evidence))):
            return release.readback(config, self.path, raw, OLD)

    def test_local_wrong_folder(self):
        for key in ('WorkingDirectory', 'ProgramArguments'):
            wrong = old_descriptor(self.config)
            if key == 'WorkingDirectory':
                wrong[key] = str(self.root)
            else:
                wrong[key][1] = str(self.root/'server')
            with self.assertRaisesRegex(release.ReleaseError, 'folder'):
                self.local_receipt(raw=plistlib.dumps(wrong))

    def test_local_dead_process(self):
        with self.assertRaisesRegex(release.ReleaseError, 'process'):
            self.local_receipt(alive=False)

    def test_local_missing_refusal(self):
        with self.assertRaisesRegex(release.ReleaseError, 'refusal'):
            self.local_receipt(refused=False)

    def test_local_healthy_process(self):
        receipt = self.local_receipt()
        self.assertTrue(receipt['refused'])
        self.assertEqual(receipt['pid'], 123)

    def test_local_readback_requires_explicit_mode_and_no_stream(self):
        local = dict(self.config, readback='local', probe_stream=None)
        write(self.path, json.dumps(local))
        write_equivalence(self.root, self.root)
        self.assertEqual(release.load_config(self.path)[0], local)
        for invalid in (dict(local, readback='unknown'), dict(self.config, probe_stream=None),
                        dict(self.config, readback='local')):
            write(self.path, json.dumps(invalid))
            write_equivalence(self.root, self.root)
            with self.assertRaises(release.ReleaseError):
                release.load_config(self.path)

    def test_explicit_owner_equivalence_required_before_staging(self):
        receipt = self.root/'equivalence.json'
        original = json.loads(receipt.read_bytes())
        for name in ('settings_verified', 'boards_verified', 'credential_verified'):
            write(receipt, json.dumps({**original, name: False}))
            with self.assertRaises(release.ReleaseError):
                release.Switch(self.path)
        receipt.unlink()
        with self.assertRaises(release.ReleaseError):
            release.Switch(self.path)

    def test_existing_credential_in_place_and_drift_refusal(self):
        credential = Path(self.config['credential'])
        original = credential.stat()
        _, fingerprints = release.load_config(self.path)
        self.assertTrue(os.path.samestat(original, credential.stat()))
        self.assertEqual(fingerprints['credential'], release.digest(credential.read_bytes()))
        write(credential, 'different-disposable-value')
        with self.assertRaisesRegex(release.ReleaseError, 'equivalence check required'):
            release.Switch(self.path)
        self.assertFalse((self.root/'transaction.json').exists())

    def test_executable_profile_is_only_hashed_and_never_imported(self):
        file = self.root/'legacy/legacy.js'
        transaction = release.Switch(self.path)
        self.assertEqual(transaction.fingerprints['legacy_profile'], release.digest(file.read_bytes()))
        file.parent.chmod(0o700)
        file.unlink()
        write(file, 'throw new Error("changed");', 0o444)
        file.parent.chmod(0o555)
        with self.assertRaises(release.ReleaseError):
            release.Switch(self.path)
        file.parent.chmod(0o700)
        file.unlink()
        file.symlink_to(self.profile)
        with self.assertRaises(release.ReleaseError):
            release.Switch(self.path)

    def test_legacy_file_and_parent_must_remain_immutable_and_unaliased(self):
        file = self.root/'legacy/legacy.js'
        for path, expected in ((file, 0o444), (file.parent, 0o555)):
            path.chmod(expected | 0o200)
            with self.assertRaises(release.ReleaseError):
                release.Switch(self.path)
            self.assertEqual(path.stat().st_mode & 0o777, expected | 0o200)
            path.chmod(expected)
        os.link(file, self.root/'alias')
        with self.assertRaises(release.ReleaseError):
            release.Switch(self.path)

    def mapped(self, plist):
        return plistlib.loads(release.descriptor(self.config, self.path, plistlib.dumps(plist), OLD, NEW))

    def private_legacy(self):
        file = Path(self.config['legacy_profile'])
        file.parent.chmod(0o700)
        file.chmod(0o600)
        plist = environment_descriptor(self.config, {'OTHER': 'preserve'})
        Path(self.config['plist']).write_bytes(plistlib.dumps(plist))
        return plist

    def test_repeat_upgrade_changes_only_release_paths(self):
        # The transaction has a fresh probe. The service still uses its original file.
        request = {**self.config, 'probe_stream': 'local:next-probe'}
        old = release.app_path(self.config, OLD)
        new = release.app_path(self.config, NEW)
        active = {**self.plist, 'EnvironmentVariables': {'OTHER': 'preserve'},
                  'ProgramArguments': [self.config['node'], str(old/'server'), '--config', str(self.path)]}
        expected = {**active, 'WorkingDirectory': str(new),
                    'ProgramArguments': [self.config['node'], str(new/'server'), '--config', str(self.path)]}
        raw = plistlib.dumps(active, fmt=plistlib.FMT_BINARY)
        mapped = release.descriptor(request, self.root/'next/host.json', raw, OLD, NEW)
        self.assertEqual(plistlib.loads(mapped), expected)
        self.assertEqual(plistlib.loads(raw), active)
        with self.assertRaises(release.ReleaseError):
            release.descriptor({**request, 'port': 12346}, self.root/'next/host.json', raw, OLD, NEW)

    def test_repeat_upgrade_refuses_ambiguous_or_unverified_inputs(self):
        argv = [*self.plist['ProgramArguments'][:2], '--config', str(self.path)]
        for tail in ([], [str(self.path), '--port', '12345'], ['relative.json'], [str(self.root/'missing.json')]):
            with self.assertRaises(release.ReleaseError):
                self.mapped({**self.plist, 'ProgramArguments': argv[:3]+tail})
        for name in ('PENTACLE_CONFIG', 'PENTACLE_DESKTOP_CONFIG'):
            with self.assertRaises(release.ReleaseError):
                self.mapped({**self.plist, 'ProgramArguments': argv, 'EnvironmentVariables': {name: 'other'}})
        (self.root/'equivalence.json').unlink()
        with self.assertRaises(release.ReleaseError):
            self.mapped({**self.plist, 'ProgramArguments': argv})

    def test_six_flags_and_private_environment_become_one_config(self):
        plist = self.private_legacy()
        file = Path(self.config['legacy_profile'])
        original = (file.stat().st_ctime_ns, file.parent.stat().st_ctime_ns, file.read_bytes())
        transaction = release.Switch(self.path)
        self.assertEqual(transaction.fingerprints['legacy_profile'], release.digest(original[2]))
        app = release.app_path(self.config, NEW)
        self.assertEqual(self.mapped(plist), {**plist, 'EnvironmentVariables': {'OTHER': 'preserve'},
                         'WorkingDirectory': str(app), 'ProgramArguments':
                         [self.config['node'], str(app/'server'), '--config', str(self.path)]})
        self.assertEqual(original, (file.stat().st_ctime_ns, file.parent.stat().st_ctime_ns, file.read_bytes()))
        transaction.state = {'fingerprints': transaction.fingerprints}
        write(file, 'throw new Error("changed");')
        with self.assertRaises(release.ReleaseError), patch.object(release, 'run') as commands:
            transaction.rollback()
        commands.assert_not_called()
        write(file, original[2].decode())
        replacement = file.parent/'replacement'
        write(replacement, original[2].decode())
        replacement.replace(file)
        with self.assertRaises(release.ReleaseError):
            transaction.check_inputs()

    def test_environment_requires_exact_source_arguments_and_mode_pair(self):
        with self.assertRaises(release.ReleaseError):
            self.mapped(environment_descriptor(self.config, {}))
        plist = self.private_legacy()
        argv = plist['ProgramArguments']
        env = plist['EnvironmentVariables']
        for args in [argv[:-2], argv + argv[-2:], argv + ['--profile', self.config['legacy_profile']],
                     argv + ['--config', str(self.path)], *[argv[:i] + ['unexpected'] + argv[i+1:] for i in range(len(argv))]]:
            with self.assertRaises(release.ReleaseError):
                self.mapped({**plist, 'ProgramArguments': args})
        for values in [{}, {'PENTACLE_CONFIG': str(self.profile)}, {**env, 'PENTACLE_DESKTOP_CONFIG': ''},
                       {'PENTACLE_CONFIG': ''}, {**env, 'OTHER': 1}, []]:
            with self.assertRaises(release.ReleaseError):
                self.mapped({**plist, 'EnvironmentVariables': values})
        with self.assertRaises(release.ReleaseError):
            self.mapped(self.plist)
        file = Path(self.config['legacy_profile'])
        for item, bad, good in [(file, 0o644, 0o600), (file.parent, 0o755, 0o700), (file, 0o444, 0o600)]:
            item.chmod(bad)
            with self.assertRaises(release.ReleaseError):
                release.Switch(self.path)
            item.chmod(good)
        os.link(file, self.root/'alias')
        with self.assertRaises(release.ReleaseError):
            release.Switch(self.path)

    def test_loaded_environment_must_match_before_and_after_conversion(self):
        plist = self.private_legacy()
        old = printed(self.config, plist, 123)
        key = 'PENTACLE_CONFIG => ' + self.config['legacy_profile']
        for actual in [old.replace(key, ''), old.replace(key, key + '.other'), old.replace(key, key + '\n' + key),
                       old.replace('OTHER => preserve', 'OTHER => changed'),
                       old.replace(key, key + '\nPENTACLE_DESKTOP_CONFIG => other'),
                       old.replace('environment = {', 'inherited environment = {')]:
            with patch.object(release, 'run', return_value=self.result(output=actual)), self.assertRaises(release.ReleaseError):
                release.job(self.config, plistlib.dumps(plist), time.monotonic() + 2)
        new = self.mapped(plist)
        for source in (plist, new):
            output = printed(self.config, source, 123)
            with patch.object(release, 'run', return_value=self.result(output=output)):
                self.assertEqual(release.job(self.config, plistlib.dumps(source), time.monotonic() + 2)['pid'], 123)
            foreign = 'inherited environment = {\n' + key + '\n}\n' + output
            with patch.object(release, 'run', return_value=self.result(output=foreign)), self.assertRaises(release.ReleaseError):
                release.job(self.config, plistlib.dumps(source), time.monotonic() + 2)

    def test_map_explicit_legacy_options_and_retain_other_keys(self):
        plist = {**self.plist, 'KeepAlive': True, 'EnvironmentVariables': {'OTHER': 'preserve'}}
        target = self.mapped(plist)
        app = release.app_path(self.config, NEW)
        self.assertEqual(target, {**plist, 'WorkingDirectory': str(app), 'ProgramArguments':
                          [self.config['node'], str(app/'server'), '--config', str(self.path)]})
        argv = plist['ProgramArguments']
        for i in range(len(argv)):
            changed = [*argv[:i], 'unexpected', *argv[i+1:]]
            with self.assertRaises(release.ReleaseError):
                self.mapped({**plist, 'ProgramArguments': changed})
        for patch_values in ({'Label': 'other'}, {'WorkingDirectory': '/'}, {'Program': '/bin/false'},
                             {'EnvironmentVariables': {'PENTACLE_CONFIG': 'unrelated'}},
                             {'ProgramArguments': argv + argv[-2:]}):
            with self.assertRaises(release.ReleaseError):
                self.mapped({**plist, **patch_values})

    def test_private_files_are_bound_and_never_written_by_rollback(self):
        for file in (self.path, self.profile, self.root/'credential'):
            transaction = release.Switch(self.path)
            transaction.state = {'fingerprints': transaction.fingerprints}
            original = file.read_bytes()
            file.write_bytes(original + b' ')
            with patch.object(release, 'run') as commands:
                with self.assertRaises(release.ReleaseError):
                    transaction.rollback()
                commands.assert_not_called()
            self.assertEqual(file.read_bytes(), original + b' ')
            file.write_bytes(original)
            file.chmod(0o644)
            with self.assertRaises(release.ReleaseError):
                release.load_config(self.path)
            file.chmod(0o600)

    def test_private_legacy_file_cannot_alias_a_mapping_or_credential(self):
        self.private_legacy()
        alias = self.root/'alias'
        os.link(self.config['legacy_profile'], alias)
        with self.assertRaises(release.ReleaseError):
            release.read_private_input(alias, content=True)
        with self.assertRaises(release.ReleaseError):
            release.read_private_input(self.root/'legacy/../profile.js', content=True)

    def test_profile_mismatch_and_unsafe_inputs_fail_closed(self):
        for values in ({'identity': 'token'}, {'operator_login': 'other@example.test'}, {'port': True},
                       {'bind': '0.0.0.0'}, {'origin': 'http://localhost'}, {'label': 'foo/bar'},
                       {'release_root': str(self.root/'catalog/subdir')}, {'profile': str(self.root/'credential')}):
            write(self.path, json.dumps({**self.config, **values}))
            with self.assertRaises(release.ReleaseError):
                release.load_config(self.path)
        write(self.path, json.dumps(self.config))
        self.data['chatStream']['tokenPath'] = str(self.root/'another')
        write(self.profile, 'module.exports = ' + json.dumps(self.data) + ';\n')
        with self.assertRaises(release.ReleaseError):
            release.load_config(self.path)

    def test_release_root_lock_excludes_other_transactions(self):
        releases = Path(self.config['release_root'])
        releases.mkdir(mode=0o700)
        lock = release.lock_releases(releases)
        try:
            with self.assertRaises(release.ReleaseError):
                release.lock_releases(releases)
        finally:
            os.close(lock)
        os.close(release.lock_releases(releases))

    def test_repeat_upgrade_detects_replacement_of_installed_receipt(self):
        request = self.root/'next'
        request.mkdir(mode=0o700)
        write(request/'host.json', self.path.read_text())
        receipt = self.root/'equivalence.json'
        write(request/'equivalence.json', receipt.read_text())
        transaction = release.Switch(request/'host.json')
        installed = {**self.plist, 'ProgramArguments': [*self.plist['ProgramArguments'][:2], '--config', str(self.path)]}
        transaction.state = {'old': {'plist': release.base64.b64encode(plistlib.dumps(installed)).decode()},
                             'fingerprints': transaction.fingerprints,
                             'installed': release.load_config(self.path)[1]}
        transaction.check_inputs()
        write(receipt, receipt.read_text() + ' ')
        with self.assertRaises(release.ReleaseError):
            transaction.check_inputs()

    def test_concurrent_operation_is_refused(self):
        lock = release.acquire_config_lock(self.path)
        try:
            with self.assertRaises(release.ReleaseError):
                release.acquire_config_lock(self.path)
        finally:
            os.close(lock)

    def test_immutable_release_refuses_escape_before_chmod_and_detects_new_bytes(self):
        tree = self.root/'tree'
        tree.mkdir()
        item = tree/'file'
        item.symlink_to(self.profile)
        with self.assertRaises(release.ReleaseError):
            release.freeze_release(tree)
        item.unlink()
        os.link(self.profile, item)
        with self.assertRaises(release.ReleaseError):
            release.freeze_release(tree)
        self.assertEqual(self.profile.stat().st_mode & 0o777, 0o600)
        item.unlink()
        write(item, 'first')
        previous = release.release_digest(tree)
        write(item, 'second')
        self.assertNotEqual(previous, release.release_digest(tree))
        (self.root/'releases').symlink_to(tree)
        with self.assertRaises(release.ReleaseError):
            release.app_path(self.config, OLD)

    def test_archive_stamp_precedes_install_and_must_survive_build(self):
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode='w'):
            pass
        app = release.app_path(self.config, NEW)
        stamp = app/'build-sha.txt'
        (self.root/'releases').mkdir()

        def command(argv, **kwargs):
            if argv[0] == 'git':
                if 'cat-file' in argv:
                    return self.result(output='commit')
                return subprocess.CompletedProcess(argv, 0, archive.getvalue(), b'')
            if argv[0] == self.config['npm']:
                self.assertEqual(stamp.read_text(), NEW + '\n')
                if 'build:web' in argv:
                    dist = app/'renderer/dist/web'
                    dist.mkdir(parents=True)
                    write(dist/'build-commit.json', json.dumps({'build_commit': NEW}))
                    write(stamp, OLD + '\n')
            return self.result()

        with patch.object(release, 'run', side_effect=command), self.assertRaisesRegex(release.ReleaseError, 'build identity'):
            release.stage(self.config, self.root, NEW)

    def test_unowned_plist_rejected_before_bootout(self):
        target = Path(self.config['plist'])
        target.write_bytes(self.raw)
        transaction = release.Switch(self.path)
        transaction.state = {'mode': target.stat().st_mode & 0o777}
        with patch.object(transaction, 'raw', return_value=self.raw), patch.object(release, 'run') as commands:
            target.write_bytes(b'other')
            with self.assertRaises(release.ReleaseError):
                transaction.current()
            target.unlink()
            target.symlink_to(self.profile)
            with self.assertRaises(release.ReleaseError):
                transaction.current()
            commands.assert_not_called()

    def result(self, code=0, output=''):
        error = f'Could not find service "{self.config["label"]}" in fixture domain' if code == 113 else ''
        return subprocess.CompletedProcess([], code, output.encode(), error.encode())

    def test_foreign_listener_address_owner_and_pid_are_refused(self):
        job = self.result(output=printed(self.config, self.plist, 123))
        listener = f"p123\nu{os.getuid()}\nn127.0.0.1:12345\n"
        for row in [listener.replace('123\n', '456\n'), listener.replace('127.0.0.1', '*'),
                    listener.replace('u', 'u999'), listener + 'p234\n', '']:
            with patch.object(release, 'run', side_effect=[job, self.result(output=row)]):
                with self.assertRaises(release.ReleaseError):
                    release.observe(self.config, self.raw, time.monotonic() + 3)

    def test_rollback_waits_for_exiting_job_without_second_bootout(self):
        job = self.result(output=printed(self.config, self.plist, 123))
        absent = self.result(1)
        replies = [self.result(), job, absent, job, absent, self.result(113), absent]
        with patch.object(release, 'run', side_effect=replies) as run, patch.object(release.time, 'sleep'):
            release.stop(self.config, self.raw)
            self.assertEqual(sum(call.args[0][1] == 'bootout' for call in run.call_args_list), 1)
            times = [call.kwargs['timeout'] for call in run.call_args_list[1:]]
            self.assertTrue(all(0 < b <= a <= release.JOB_EXIT_SECONDS for a, b in zip(times, times[1:])))

    def test_rollback_job_verify_foreign_descriptor_fails_closed(self):
        job = printed(self.config, self.plist, 123)
        for line in ['pid = 123', 'working directory = ', 'path = ', self.config['node']]:
            wrong = job.replace(line, line + 'other')
            with patch.object(release, 'run', side_effect=[self.result(), self.result(output=wrong)]):
                with self.assertRaises(release.ReleaseError):
                    release.stop(self.config, self.raw)

    def test_process_change_between_readback_and_stop_prevents_bootout(self):
        job = self.result(output=printed(self.config, self.plist, 456))
        with patch.object(release, 'run', return_value=job) as run, self.assertRaises(release.ReleaseError):
            release.stop(self.config, self.raw, 123)
        self.assertEqual([call.args[0][1] for call in run.call_args_list], ['print'])

    def test_put_back_after_interrupted_stop_requires_pid_exit(self):
        transaction = release.Switch(self.path)
        transaction.state = {'fingerprints': transaction.fingerprints, 'phase': 'stopping',
                             'journal': [{'phase': 'stopping', 'receipt': {'pid': 123}}]}
        with patch.object(transaction, 'check_tree'), patch.object(transaction, 'raw', return_value=self.raw), \
             patch.object(transaction, 'current', return_value=(self.raw, None, None)), \
             patch.object(release, 'wait_for', side_effect=release.ReleaseError('still running')) as wait, \
             patch.object(release, 'start') as start, self.assertRaisesRegex(release.ReleaseError, 'still running'):
            transaction.rollback()
        wait.assert_called_once_with(self.config, self.raw, absent=True, old_pid=123)
        start.assert_not_called()

    def test_bootout_absence_status_needs_independent_absence_readback(self):
        job = self.result(output=printed(self.config, self.plist, 123))
        missing = self.result(113)
        unrelated = subprocess.CompletedProcess([], 113, b'', b'Could not find service "another" in fixture domain')
        with patch.object(release, 'run', return_value=unrelated), self.assertRaises(release.ReleaseError):
            release.job(self.config, self.raw, time.monotonic() + 2)
        with patch.object(release, 'run', side_effect=[missing, job]):
            with self.assertRaises(release.ReleaseError):
                release.stop(self.config, self.raw)
        with patch.object(release, 'run', side_effect=[missing, missing, missing, self.result(1)]):
            release.stop(self.config, self.raw)

    def test_rollback_job_verify_deadline_fails_closed(self):
        for outcome in (self.result(113), subprocess.TimeoutExpired([], 1)):
            with patch.object(release, 'run', side_effect=[outcome]) as run, \
                 patch.object(release.time, 'monotonic', side_effect=[1, 2]):
                with self.assertRaises(release.ReleaseError):
                    release.job(self.config, self.raw, 2)
                self.assertEqual(run.call_args.kwargs['timeout'], 1)

    def test_job_disappears_before_only_its_own_listener_exits(self):
        pid = self.result(output=f"p123\nu{os.getuid()}\nn127.0.0.1:12345\n")
        gone = self.result(113)
        with patch.object(release, 'run', side_effect=[gone, pid, gone, self.result(1), self.result(1)]), patch.object(release.time, 'sleep'):
            release.wait_for(self.config, self.raw, absent=True, old_pid=123)
        with patch.object(release, 'run', side_effect=[gone, pid]), self.assertRaises(release.ReleaseError):
            release.wait_for(self.config, self.raw, absent=True, old_pid=456)

    def test_listener_and_job_gone_but_owned_pid_must_exit_before_bootstrap(self):
        gone, absent = self.result(113), self.result(1)
        with patch.object(release, 'run', side_effect=[gone, absent, self.result(), gone, absent, absent]) as run, \
             patch.object(release.time, 'sleep') as sleep:
            release.wait_for(self.config, self.raw, absent=True, old_pid=123)
            sleep.assert_called_once()
            self.assertEqual([c.args[0] for c in run.call_args_list[2::3]], [['/bin/ps', '-p', '123']] * 2)
        with patch.object(release, 'run', side_effect=[gone, absent, self.result(2)]), self.assertRaises(release.ReleaseError):
            release.wait_for(self.config, self.raw, absent=True, old_pid=123)

    def test_listener_wait_rejects_late_and_stale_pid(self):
        with patch.object(release, 'observe', return_value=({'pid': 1}, 1)), \
             patch.object(release.time, 'sleep', side_effect=RuntimeError('waiting')) as pause:
            with self.assertRaisesRegex(RuntimeError, 'waiting'):
                release.wait_for(self.config, self.raw, old_pid=1)
            pause.assert_called_once()
        with patch.object(release.time, 'monotonic', side_effect=[0, release.LISTENER_SECONDS]):
            with self.assertRaises(release.ReleaseError):
                release.wait_for(self.config, self.raw)


class ReleaseRehearsal(unittest.TestCase):
    @unittest.skipUnless(sys.platform.startswith('linux') and HOSTED, 'hosted candidate rehearsal only')
    def test_hosted_candidate_build_install_failure_and_put_back(self):
        self.assertEqual(Path(os.environ['DESKTOP_REHEARSAL_REPO']).resolve(), ROOT)
        disposable(archive=True, native=False)

    @unittest.skipUnless(sys.platform == 'darwin' and HOSTED, 'requires a disposable hosted macOS login domain')
    def test_native_install_after_probe_and_one_command_rollback(self):
        self.assertEqual(Path(os.environ['DESKTOP_REHEARSAL_REPO']).resolve(), ROOT)
        disposable(archive=True, native=True)


if __name__ == '__main__':
    if sys.argv[1:] == ['--loopback'] and sys.platform.startswith('linux'):
        disposable(archive=False, native=False)
    elif sys.argv[1:] == ['--disposable-macos'] and sys.platform == 'darwin' and not os.getenv('CI'):
        disposable(archive=True, native=True)
    else:
        unittest.main()
