#!/usr/bin/env python3
"""In-place switch, failure and executable put-back with synthetic inputs."""
from contextlib import contextmanager
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import shutil
import socket
import socketserver
import subprocess
import sys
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


def fixture_equivalence(root):
    (root/'legacy').mkdir()
    write(root/'legacy/legacy.js', "throw new Error('legacy profile was evaluated');\n", 0o444)
    (root/'legacy').chmod(0o555)
    paths = dict(config='host.json', profile='profile.js', legacy_profile='legacy/legacy.js', credential='credential')
    values = {key: release.digest((root/name).read_bytes()) for key, name in paths.items()}
    write(root/'equivalence.json', json.dumps({'sha256': values, 'settings_verified': True,
                                                'boards_verified': True, 'credential_verified': True}))


def old_descriptor(config, extra=None):
    app = release.app_path(config, OLD)
    return {'Label': config['label'], 'RunAtLoad': True, 'WorkingDirectory': str(app),
            'ProgramArguments': [config['node'], str(app/'server'), '--profile', config['legacy_profile'],
                                 '--auth', 'tailscale', '--allow-login', config['allowed_login'],
                                 '--operator-login', config['operator_login'], '--origin', config['origin'],
                                 '--bind', config['bind'], '--port', str(config['port'])], **(extra or {})}


def printed(config, plist, pid):
    return ('path = ' + config['plist'] + '\nworking directory = ' + plist['WorkingDirectory']
            + '\narguments = {\n' + '\n'.join(plist['ProgramArguments']) + '\n}\npid = ' + str(pid) + '\n')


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
                process = subprocess.Popen(loaded['ProgramArguments'], cwd=loaded['WorkingDirectory'],
                                           env=loaded['EnvironmentVariables'], stdout=subprocess.DEVNULL)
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
    for directory in ['server', 'main', 'lib', 'config', 'node_modules', 'pentacle-chat-core', 'renderer/dist/web']:
        shutil.copytree(ROOT/directory, app/directory, symlinks=True)
    (app/'scripts').mkdir()
    for file in ['renderer/assistant_role.js', 'package.json', 'config-loader.js', 'pentacle.config.example.js',
                 'scripts/desktop-probe.cjs', 'scripts/desktop-release.py', 'scripts/desktop-pty.cjs']:
        shutil.copy2(ROOT/file, app/file)
    (app/'build-sha.txt').write_text(NEW)
    stamp = app/'renderer/dist/web/build-commit.json'
    stamp.write_text(json.dumps({**json.loads(stamp.read_text()), 'build_commit': NEW}))
    release.freeze_release(app.parent)
    return {'sha': NEW, 'tree': release.release_digest(app),
            'bundle': release.digest((app/'renderer/dist/web/next/bundle.js').read_bytes())}


def synthetic_previous(app, old):
    # Distinct entry, bundle, build id, SHA and legacy CLI. Both hosts speak to
    # the same isolated daemon. No old production package is required in CI.
    shutil.copytree(app, old, symlinks=True)
    for base, _, files in os.walk(old):
        Path(base).chmod(0o700)
    for item in ['build-sha.txt', 'renderer/dist/web/build-commit.json', 'renderer/dist/web/next/bundle.js',
                 'renderer/dist/web/next/index.html', 'server/index.js']:
        (old/item).chmod(0o600)
    (old/'build-sha.txt').write_text(OLD)
    dist = old/'renderer/dist/web'
    stamp = dist/'build-commit.json'
    stamp.write_text(json.dumps({**json.loads(stamp.read_text()), 'build_commit': OLD}))
    with (dist/'next/bundle.js').open('a') as bundle:
        bundle.write('\n// previous synthetic build\n')
    with (dist/'next/index.html').open('a') as entry:
        entry.write('\n<!--previous-->')
    (old/'server/index.js').rename(old/'server/host.js')
    # Let bootout return while the owned process still holds its listener.
    write(old/'server/index.js', "process.once('SIGTERM', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900));\n"
          "const args = process.argv.slice(2), i = args.indexOf('--profile') + 1;\n"
          "args[i] = require('node:path').join(require('node:path').dirname(args[i]), '..', 'profile.js');\n"
          "require('./host').main(args);\n")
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
        write(board, '/* fixture */')
        write(root/'catalog/v1/catalog.json', json.dumps({'catalog_version': 'v1', 'schema_version': 1,
            'libs': [{'path': 'web/board.js', 'sha256': release.digest(board.read_bytes())}]}))
        write(root/'credential', 'fixture-only')
        profile = {'appName': 'Fixture', 'features': {'chatUi': True}, 'hosts': {'local': {'kind': 'local'}},
                   'agents': {}, 'dashboards': {'catalogRoot': str(root/'catalog'), 'designLibraryRoot': str(root/'design')},
                   'chatStream': {'url': 'ws://127.0.0.1:' + str(ports['daemon']), 'localHost': 'local',
                                  'hosts': ['local'], 'tokenPath': config['credential']}}
        write(root/'profile.js', 'module.exports = ' + json.dumps(profile) + ';\n')
        yield ports
    finally:
        proc.terminate()
        proc.wait(timeout=10)
        proc.stdout.close()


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

    def state():
        return json.loads((root/'transaction.json').read_text())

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

    with fixture(root, config, env) as ports:
        write(file, json.dumps(config))
        fixture_equivalence(root)
        sha = subprocess.check_output(['git', '-C', ROOT, 'rev-parse', 'HEAD'], text=True).strip() if archive else NEW
        app = release.app_path(config, sha)
        if archive:
            invoke(sys.executable, SCRIPT, 'stage', file, ROOT, sha)
        else:
            write(root/'staged.json', json.dumps(local_candidate(app)))
        invoke(config['node'], app/'scripts/desktop-pty.cjs')
        synthetic_previous(app, release.app_path(config, OLD))
        old = plistlib.dumps(old_descriptor(config, {'EnvironmentVariables': env}))
        Path(config['plist']).write_bytes(old)
        with nullcontext() if native else linux_jobs(root, config):
            with disposable_job(config, old):
                script = app/'scripts/desktop-release.py'
                invoke(sys.executable, script, 'prepare', file, OLD, sha)
                before = state()['before']
                terminal()
                invoke(sys.executable, script, 'switch', file)
                first = state()['journal'][-1]['receipt']
                assert first['pid'] != before['pid'] and first['bundle'] != before['bundle']
                assert first['build_id'] != before['build_id'] and first['release_sha'] == sha
                terminal()
                invoke(sys.executable, script, 'restart', file)
                restarted = state()['journal'][-1]['receipt']
                assert restarted['pid'] != first['pid'] and restarted['bundle'] == first['bundle']
                terminal()
                write(root/'fail-readback', 'corrupt one response')
                failure = invoke(sys.executable, script, 'verify', file, fail=True)
                assert b'previous release restored' in failure.stderr and state()['phase'] == 'restored'
                assert Path(config['plist']).read_bytes() == old and not (root/'fail-readback').exists()
                terminal()
                # Prove the executable also restores an active candidate on its own.
                (root/'transaction.json').rename(root/'failed-transaction.json')
                (root/'put-back').rename(root/'first-put-back')
                invoke(sys.executable, script, 'prepare', file, OLD, sha)
                invoke(sys.executable, script, 'switch', file)
                invoke(root/'put-back')
                assert Path(config['plist']).read_bytes() == old and state()['phase'] == 'restored'
                terminal()
                previous = json.loads((root/'failed-transaction.json').read_text())
                timings = [{row['phase']: row['elapsed_ms']} for row in previous['journal'] + state()['journal']
                           if 'elapsed_ms' in row]
                for transaction in (previous, state()):
                    restored = transaction['journal'][-1]['receipt']
                    assert restored['bundle'] == before['bundle'] and restored['entry'] == before['entry']
                    assert restored['transcript'] == before['transcript'] and restored['daemon'] == before['daemon']
                    assert transaction['fingerprints'] == release.load_config(file)[1]
    for port in [ports['proxy'], ports['daemon'], config['port']]:
        with socket.socket() as check:
            assert check.connect_ex(('127.0.0.1', port)) != 0
    print(json.dumps({'sha': sha, 'native': native, 'archive': archive, 'before': before['build_id'],
                      'after': first['build_id'], 'bundle': first['bundle'], 'wait_ms': timings,
                      'listener_deadline_seconds': release.LISTENER_SECONDS, 'exit_deadline_seconds': release.JOB_EXIT_SECONDS,
                      'native_pty': True, 'web_pty': True, 'restart': True, 'failed_readback_restored': True,
                      'put_back_restored': True, 'transcript_unchanged': True, 'daemon_unchanged': True, 'cleanup': True}))


def disposable(*, archive, native):
    with tempfile.TemporaryDirectory(dir='/private/tmp' if native else None) as scratch:
        root = Path(scratch).resolve()
        try:
            rehearse(root, archive=archive, native=native)
        finally:
            if (root/'legacy').exists():
                (root/'legacy').chmod(0o700)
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
        return subprocess.CompletedProcess([], code, output.encode(), b'')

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

    def test_bootout_absence_status_needs_independent_absence_readback(self):
        job = self.result(output=printed(self.config, self.plist, 123))
        missing = self.result(113)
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
        with patch.object(release, 'run', side_effect=[gone, pid, gone, self.result(1)]), patch.object(release.time, 'sleep'):
            release.wait_for(self.config, self.raw, absent=True, old_pid=123)
        with patch.object(release, 'run', side_effect=[gone, pid]), self.assertRaises(release.ReleaseError):
            release.wait_for(self.config, self.raw, absent=True, old_pid=456)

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
