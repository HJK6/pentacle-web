#!/usr/bin/env python3
"""Switch one existing LaunchAgent between immutable web releases."""
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shlex
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.parse import urlsplit


class ReleaseError(Exception):
    pass


JOB_EXIT_SECONDS = 15
LISTENER_SECONDS = 60
CLI_MODES = (0o444, 0o555)
ENV_MODES = (0o600, 0o700)
REQUIRED = ('release_root', 'plist', 'label', 'bind', 'port', 'https_port',
            'identity', 'allowed_login', 'operator_login', 'origin', 'profile',
            'credential', 'launchctl', 'tailscale', 'lsof', 'npm', 'node', 'probe_stream', 'legacy_profile')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_private_input(path, *, content=False):
    path = Path(path)
    if not path.is_absolute() or '..' in path.parts:
        raise ReleaseError('private input unavailable')
    try:
        for parent in path.parents:
            if parent.is_symlink():
                raise ReleaseError('private input unavailable')
        parent_info = path.parent.stat()
        before = path.lstat()
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid() or before.st_nlink != 1 or
                stat.S_IMODE(before.st_mode) != 0o600 or not stat.S_ISDIR(parent_info.st_mode) or
                parent_info.st_uid != os.getuid() or stat.S_IMODE(parent_info.st_mode) != 0o700 or (content and before.st_size > 1024 * 1024)):
            raise ReleaseError('private input unavailable')
        fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
        try:
            opened = os.fstat(fd)
            if (not stat.S_ISREG(opened.st_mode) or opened.st_uid != os.getuid() or opened.st_nlink != 1 or
                    stat.S_IMODE(opened.st_mode) != 0o600 or (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino)):
                raise ReleaseError('private input unavailable')
            with os.fdopen(fd, 'rb', closefd=False) as source:
                data = source.read() if content else source.read(1)
            after = path.lstat()
            if (not os.path.samestat(after, opened) or after.st_ctime_ns != opened.st_ctime_ns
                    or after.st_nlink != 1):
                raise ReleaseError('private input unavailable')
            return data
        finally:
            os.close(fd)
    except (OSError, ValueError):
        raise ReleaseError('private input unavailable') from None

def acquire_config_lock(path):
    import fcntl
    path = Path(path)
    read_private_input(path, content=True)
    before, parent = path.lstat(), path.parent.lstat()
    fd = os.open(path.parent, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0) | getattr(os, 'O_NOFOLLOW', 0))
    try:
        opened = os.fstat(fd)
        if (not stat.S_ISDIR(opened.st_mode) or opened.st_uid != os.getuid() or opened.st_mode & 0o077 or
                (opened.st_dev, opened.st_ino) != (parent.st_dev, parent.st_ino)):
            raise ReleaseError('private input unavailable')
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ReleaseError('release operation already running') from None
        after, parent_after = path.lstat(), path.parent.lstat()
        if ((after.st_dev, after.st_ino) != (before.st_dev, before.st_ino) or
                (parent_after.st_dev, parent_after.st_ino) != (opened.st_dev, opened.st_ino)):
            raise ReleaseError('private input unavailable')
        return fd
    except Exception:
        os.close(fd)
        raise

def legacy_fingerprint(path, *, expected_modes=None):
    # The previous host owns this executable profile. Hash in place, never
    # evaluate it, parse it as a module or move any of its contents.
    file = Path(path)
    if file.resolve(strict=True) != file:
        raise ReleaseError('indirect legacy profile refused')
    before, parent = file.lstat(), file.parent.lstat()
    modes = stat.S_IMODE(before.st_mode), stat.S_IMODE(parent.st_mode)
    if (not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid() or before.st_nlink != 1
            or not 0 < before.st_size <= 1024 * 1024
            or not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid()
            or modes not in (CLI_MODES, ENV_MODES) or (expected_modes and modes != expected_modes)):
        raise ReleaseError('unsafe legacy profile')
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as source:
        opened = os.fstat(fd)
        if not os.path.samestat(before, opened) or opened.st_ctime_ns != before.st_ctime_ns:
            raise ReleaseError('legacy profile changed')
        value = hashlib.file_digest(source, 'sha256').hexdigest()
        after = file.lstat()
        current_parent = file.parent.lstat()
        if (not os.path.samestat(before, after) or before.st_ctime_ns != after.st_ctime_ns
                or not os.path.samestat(parent, current_parent) or parent.st_ctime_ns != current_parent.st_ctime_ns):
            raise ReleaseError('legacy profile changed')
    identity = [before.st_dev, before.st_ino, before.st_ctime_ns, parent.st_dev, parent.st_ino,
                before.st_uid, stat.S_IMODE(before.st_mode), stat.S_IMODE(parent.st_mode)]
    return value, identity


def load_config(path):
    path = Path(path)
    parent = path.parent
    if parent.is_symlink():
        raise ReleaseError('private config parent is not private')
    parent_info = parent.stat()
    if not stat.S_ISDIR(parent_info.st_mode) or parent_info.st_uid != os.getuid() or parent_info.st_mode & 0o077:
        raise ReleaseError('private config parent is not private')
    if path.is_symlink():
        raise ReleaseError('private config must be a private regular file')
    info = path.stat()
    mode = info.st_mode
    if not stat.S_ISREG(mode) or info.st_uid != os.getuid() or mode & 0o077:
        raise ReleaseError('private config must be a private regular file')
    raw = read_private_input(path, content=True)
    config = json.loads(raw)
    if any(key not in config for key in REQUIRED):
        raise ReleaseError('private config is incomplete')
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*', config['label']):
        raise ReleaseError('invalid service label')
    if config['bind'] != '127.0.0.1':
        raise ReleaseError('listener must be IPv4 loopback')
    if (type(config['port']) is not int or type(config['https_port']) is not int
            or not (1 <= config['port'] <= 65535 and 1 <= config['https_port'] <= 65535)):
        raise ReleaseError('invalid configured port')
    origin = urlsplit(config['origin'])
    if (config['identity'] != 'tailscale' or not config['allowed_login'] or origin.scheme != 'https'
            or not origin.hostname or origin.username or origin.password or origin.path not in ('', '/')
            or origin.query or origin.fragment or (origin.port or 443) != config['https_port']):
        raise ReleaseError('identity configuration is incomplete')
    for name in ('release_root', 'plist', 'legacy_profile', 'profile', 'credential', 'launchctl', 'tailscale', 'lsof', 'npm', 'node'):
        if not Path(config[name]).is_absolute():
            raise ReleaseError('deployment paths must be absolute')
    legacy = Path(config['legacy_profile'])
    private = {path, Path(config['profile']), Path(config['credential']), Path(config['plist'])}
    if len(private) != 4 or legacy in private:
        raise ReleaseError('legacy profile must remain separate')
    profile_bytes = read_private_input(config['profile'], content=True)
    source = profile_bytes.decode('utf8')
    prefix = 'module.exports = '
    if not source.startswith(prefix) or not source.rstrip().endswith(';'):
        raise ReleaseError('private profile unavailable')
    profile = json.loads(source.rstrip()[len(prefix):-1])
    stream = profile.get('chatStream', {})
    token_path = stream.get('tokenPath') if isinstance(stream, dict) else None
    if (not isinstance(token_path, str) or not Path(token_path).is_absolute() or
            token_path != config['credential'] or 'token' in stream):
        raise ReleaseError('profile credential mismatch')
    daemon = urlsplit(stream.get('url', ''))
    if daemon.scheme not in ('ws', 'wss') or not daemon.hostname or daemon.username or daemon.password:
        raise ReleaseError('profile daemon endpoint unavailable')
    roles = profile.get('dashboards', {})
    roots = []
    for role in ('catalogRoot', 'designLibraryRoot'):
        value = roles.get(role)
        if not isinstance(value, str) or not Path(value).is_absolute():
            raise ReleaseError('private data root unavailable')
        root = Path(value).resolve(strict=True)
        if not root.is_dir() or not os.access(root, os.R_OK | os.X_OK):
            raise ReleaseError('private data root unavailable')
        roots.append(root)
    destinations = [legacy, Path(config['release_root']).resolve(), Path(config['plist']).resolve(),
                    (path.parent/'transaction.json').resolve()]
    for root in roots:
        if any(destination.is_relative_to(root) or root.is_relative_to(destination) for destination in destinations):
            raise ReleaseError('deployment overlaps a data root')
    reserved = {path.parent / name for name in ('transaction.json', 'put-back', 'staged.json', 'equivalence.json')}
    if reserved.intersection(private | {legacy}):
        raise ReleaseError('transaction path collision')
    mode = config.get('readback', 'signed')
    stream = config['probe_stream']
    if config['allowed_login'] != config['operator_login'] or not (
            (mode == 'signed' and isinstance(stream, str) and stream) or
            (mode == 'local' and stream is None)):
        raise ReleaseError('operator and explicit readback inputs required')
    legacy_sha, identity = legacy_fingerprint(legacy)
    fingerprints = {'config': digest(raw), 'legacy_profile': legacy_sha,
                    'profile': digest(profile_bytes),
                    'credential': digest(read_private_input(token_path, content=True))}
    receipt = read_private_input(path.parent/'equivalence.json', content=True)
    reviewed = json.loads(receipt)
    if (reviewed.get('sha256') != fingerprints or
            any(reviewed.get(field) is not True for field in
                ('settings_verified', 'boards_verified', 'credential_verified'))):
        raise ReleaseError('release owner equivalence check required')
    return config, {**fingerprints, 'equivalence': digest(receipt), 'legacy_identity': identity}

def verify_release_links(directory):
    root = Path(directory).resolve()
    links = {}
    for base, dirs, files in os.walk(root, followlinks=False):
        for name in dirs + files:
            item = Path(base)/name
            info = item.lstat()
            if stat.S_ISLNK(info.st_mode):
                if not item.resolve(strict=True).is_relative_to(root):
                    raise ReleaseError('external release symlink refused')
            elif stat.S_ISREG(info.st_mode):
                key = (info.st_dev, info.st_ino)
                count, expected = links.get(key, (0, info.st_nlink))
                if expected != info.st_nlink:
                    raise ReleaseError('release links changed')
                links[key] = (count + 1, expected)
            elif not stat.S_ISDIR(info.st_mode):
                raise ReleaseError('unsupported release file')
    if any(count != expected for count, expected in links.values()):
        raise ReleaseError('external hard-linked release file refused')

def freeze_release(directory):
    directory = Path(directory)
    verify_release_links(directory)
    for base, dirs, files in os.walk(directory, topdown=False, followlinks=False):
        for name in files + dirs:
            item = Path(base)/name
            if not item.is_symlink():
                info = item.stat()
                if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
                    raise ReleaseError('unsupported release file')
                item.chmod(info.st_mode & ~0o222)
    directory.chmod(directory.stat().st_mode & ~0o222)

def release_digest(directory):
    root = Path(directory)
    if root.is_symlink() or not root.is_dir():
        raise ReleaseError('release tree unavailable')
    verify_release_links(root)
    digest = hashlib.sha256()
    for base, dirs, files in os.walk(root, followlinks=False):
        dirs.sort()
        files.sort()
        for name in dirs + files:
            item = Path(base)/name
            rel = item.relative_to(root).as_posix().encode()
            info = item.lstat()
            digest.update(len(rel).to_bytes(4, 'big') + rel)
            digest.update(stat.S_IMODE(info.st_mode).to_bytes(4, 'big'))
            if stat.S_ISLNK(info.st_mode):
                target = os.readlink(item).encode()
                if not item.resolve(strict=True).is_relative_to(root.resolve()):
                    raise ReleaseError('external release symlink refused')
                digest.update(b'L' + len(target).to_bytes(4, 'big') + target)
            elif stat.S_ISDIR(info.st_mode):
                digest.update(b'D')
            elif stat.S_ISREG(info.st_mode):
                digest.update(b'F')
                inner = hashlib.sha256()
                with item.open('rb') as stream:
                    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                        inner.update(chunk)
                digest.update(inner.digest())
            else:
                raise ReleaseError('unsupported release file')
    return digest.hexdigest()

def atomic_write(path, content, mode):
    fd, temporary = tempfile.mkstemp(prefix='.desktop-plist-', dir=path.parent)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, 'wb') as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def run(argv, *, timeout=15, **kwargs):
    return subprocess.run(argv, capture_output=True, timeout=timeout, **kwargs)


def app_path(config, sha):
    if not re.fullmatch('[a-f0-9]{40}', sha):
        raise ReleaseError('full release SHA required')
    app = Path(config['release_root']) / (sha + '-web') / 'app'
    if app.resolve() != app:
        raise ReleaseError('indirect release path refused')
    return app


def stage(config, repo, sha):
    app = app_path(config, sha)
    kind = run(['git', '-C', repo, 'cat-file', '-t', sha], check=True)
    if kind.stdout.strip() != b'commit':
        raise ReleaseError('release commit unavailable')
    archive = run(['git', '-C', repo, 'archive', sha], check=True)
    # Never reuse a directory, even after a failed build.
    app.parent.mkdir(mode=0o700)
    app.mkdir(mode=0o700)
    with tarfile.open(fileobj=io.BytesIO(archive.stdout)) as tar:
        tar.extractall(app, filter='data')
    stamp = app / 'build-sha.txt'
    if stamp.is_symlink():
        raise ReleaseError('indirect release stamp refused')
    stamp.write_text(sha + '\n')
    with tempfile.TemporaryDirectory() as scratch:
        env = {'PATH': str(Path(config['node']).parent) + os.pathsep + os.environ['PATH'],
               'HOME': scratch, 'TMPDIR': scratch, 'GIT_CEILING_DIRECTORIES': str(app.parent)}
        for command in (['ci'], ['run', 'build:web']):
            run([config['npm'], *command], timeout=360, env=env, cwd=app, check=True)
        run([config['node'], app/'scripts/desktop-pty.cjs'], env=env, cwd=app, check=True)
    dist = app / 'renderer/dist/web'
    metadata = json.loads((dist/'build-commit.json').read_bytes())
    if metadata['build_commit'] != sha or stamp.is_symlink() or stamp.read_bytes() != (sha + '\n').encode():
        raise ReleaseError('wrong build identity')
    manifest = {item.relative_to(dist).as_posix(): digest(item.read_bytes())
                for item in sorted(dist.rglob('*')) if item.is_file()}
    if not {'next/index.html', 'next/bundle.js', 'manifest.webmanifest', 'next/report.css'} <= manifest.keys():
        raise ReleaseError('build output missing')
    (app.parent/'asset-manifest.json').write_text(json.dumps(manifest, sort_keys=True))
    freeze_release(app.parent)
    return {'sha': sha, 'tree': release_digest(app), 'bundle': manifest['next/bundle.js']}


def verified_host(config, path):
    # Only the disposable continuity probe belongs to the new transaction.
    if not Path(path).is_absolute():
        raise ReleaseError('installed host path must be absolute')
    try:
        installed, fingerprints = load_config(path)
    except (OSError, ValueError):
        raise ReleaseError('installed host unavailable') from None
    expected = {**config, 'probe_stream': installed['probe_stream']}
    if json.dumps(installed, sort_keys=True) != json.dumps(expected, sort_keys=True):
        raise ReleaseError('installed host settings changed')
    return fingerprints


def descriptor(config, config_path, raw, old_sha, new_sha):
    plist = plistlib.loads(raw)
    old = app_path(config, old_sha)
    new = app_path(config, new_sha)
    argv = plist['ProgramArguments']
    if (not isinstance(argv, list) or plist['Label'] != config['label'] or plist['WorkingDirectory'] != str(old)
            or plist.get('Program', config['node']) != config['node']
            or argv[:2] != [config['node'], str(old/'server')]):
        raise ReleaseError('unexpected descriptor')
    env = plist.get('EnvironmentVariables', {})
    if (not isinstance(env, dict) or not all(isinstance(v, str) for v in env.values())
            or 'PENTACLE_DESKTOP_CONFIG' in env):
        raise ReleaseError('ambiguous profile inputs')
    if argv[2:3] == ['--config']:
        if len(argv) != 4 or not isinstance(argv[3], str) or 'PENTACLE_CONFIG' in env:
            raise ReleaseError('unexpected installed descriptor')
        verified_host(config, argv[3])
        plist['WorkingDirectory'] = str(new)
        argv[1] = str(new/'server')
        return plistlib.dumps(plist)
    # Verify every legacy option before replacing the argument tail. A private
    # review binds the separate data-only profile and credential to that host.
    expected = {'--bind': config['bind'], '--port': str(config['port']), '--auth': config['identity'],
                '--allow-login': config['allowed_login'], '--origin': config['origin'],
                '--operator-login': config['operator_login']}
    from_env = 'PENTACLE_CONFIG' in env
    if from_env:
        if env.pop('PENTACLE_CONFIG') != config['legacy_profile']:
            raise ReleaseError('legacy profile mismatch')
    else:
        expected['--profile'] = config['legacy_profile']
    if (len(argv) != 2 + 2 * len(expected) or not all(isinstance(arg, str) for arg in argv)
            or dict(zip(argv[2::2], argv[3::2], strict=True)) != expected):
        raise ReleaseError('host mapping mismatch')
    legacy_fingerprint(config['legacy_profile'], expected_modes=ENV_MODES if from_env else CLI_MODES)
    plist['WorkingDirectory'] = str(new)
    plist['ProgramArguments'] = [config['node'], str(new/'server'), '--config', str(config_path)]
    return plistlib.dumps(plist)


def checked_plist(config):
    path = Path(config['plist'])
    info = path.lstat()
    if (path.resolve() != path or not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
            or info.st_nlink != 1 or info.st_mode & 0o022 or info.st_size > 262144):
        raise ReleaseError('unsafe descriptor')
    return path.read_bytes(), stat.S_IMODE(info.st_mode)


def job_target(config):
    return f"gui/{os.getuid()}/{config['label']}"


def within(argv, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ReleaseError('service deadline exceeded')
    try:
        result = run(argv, timeout=remaining)
    except subprocess.TimeoutExpired:
        raise ReleaseError('service read timed out') from None
    if time.monotonic() >= deadline:
        raise ReleaseError('service deadline exceeded')
    return result


def check_environment(lines, plist):
    # Only the job's explicit environment may supply the old profile. A
    # default or inherited source would survive conversion to --config.
    env = plist.get('EnvironmentVariables', {})
    if lines.count('environment = {') > 1:
        raise ReleaseError('ambiguous loaded environment')
    block = []
    if 'environment = {' in lines:
        start = lines.index('environment = {') + 1
        try:
            block = lines[start:lines.index('}', start)]
        except ValueError:
            raise ReleaseError('loaded environment unavailable') from None
    for name, value in env.items():
        if [row for row in block if row.startswith(name + ' =>')] != [name + ' => ' + value]:
            raise ReleaseError('loaded environment mismatch')
    for name in ('PENTACLE_CONFIG', 'PENTACLE_DESKTOP_CONFIG'):
        if sum(row.startswith(name + ' =>') for row in lines) != int(name in env):
            raise ReleaseError('loaded environment mismatch')


def job(config, raw, deadline):
    result = within([config['launchctl'], 'print', job_target(config)], deadline)
    if result.returncode == 113 and f'Could not find service "{config["label"]}" '.encode() in result.stderr:
        return None
    if result.returncode:
        raise ReleaseError('service status unavailable')
    plist = plistlib.loads(raw)
    lines = [line.strip() for line in result.stdout.decode().splitlines()]
    check_environment(lines, plist)
    try:
        start = lines.index('arguments = {') + 1
        args = lines[start:lines.index('}', start)]
    except ValueError:
        raise ReleaseError('loaded arguments unavailable') from None
    pids = [line[6:] for line in lines if line.startswith('pid = ')]
    if (lines.count('arguments = {') != 1 or lines.count('path = ' + config['plist']) != 1
            or args != plist['ProgramArguments']
            or any(line != 'program = ' + config['node'] for line in lines if line.startswith('program = '))
            or lines.count('working directory = ' + plist['WorkingDirectory']) != 1
            or len(pids) > 1 or (pids and not re.fullmatch('[1-9][0-9]*', pids[0]))):
        raise ReleaseError('loaded descriptor mismatch')
    return {'pid': int(pids[0]) if pids else None, 'loaded': digest(result.stdout)}


def listener(config, deadline):
    result = within([config['lsof'], '-nP', f"-iTCP:{config['port']}", '-sTCP:LISTEN', '-Fpun'], deadline)
    if result.returncode == 1 and not result.stdout and not result.stderr:
        return None
    fields = result.stdout.decode().splitlines()
    pids = [int(row[1:]) for row in fields if row.startswith('p')]
    if (result.returncode or len(pids) != 1 or pids[0] <= 0 or f'u{os.getuid()}' not in fields or
            [row for row in fields if row.startswith('n')] != [f"n{config['bind']}:{config['port']}"]):
        raise ReleaseError('unexpected listener')
    return pids[0]


def observe(config, raw, deadline, *, exiting_pid=None):
    active = job(config, raw, deadline)
    pid = listener(config, deadline)
    # launchd can drop the job record just before the owned listener exits.
    owner = active and active['pid']
    if exiting_pid and owner and owner != exiting_pid:
        raise ReleaseError('process changed during stop')
    if pid and pid != (owner or exiting_pid):
        raise ReleaseError('foreign listener')
    return active, pid


def process_alive(pid, deadline):
    result = within(['/bin/ps', '-p', str(pid)], deadline)
    if result.returncode not in (0, 1) or result.stderr:
        raise ReleaseError('previous process status unavailable')
    return result.returncode == 0


def wait_for(config, raw, *, absent=False, old_pid=None, deadline=None):
    start = time.monotonic()
    end = deadline or start + (JOB_EXIT_SECONDS if absent else LISTENER_SECONDS)
    while True:
        active, pid = observe(config, raw, end, exiting_pid=old_pid if absent else None)
        if ((absent and not active and not pid and (not old_pid or not process_alive(old_pid, end)))
                or (not absent and pid and pid != old_pid)):
            return round((time.monotonic() - start) * 1000)
        time.sleep(max(0, min(0.2, end - time.monotonic())))


def stop(config, raw, pid=None):
    if pid:
        current = job(config, raw, time.monotonic() + JOB_EXIT_SECONDS)
        if not current or current['pid'] != pid:
            raise ReleaseError('previous process changed before stop')
    result = run([config['launchctl'], 'bootout', job_target(config)])
    end = time.monotonic() + JOB_EXIT_SECONDS
    if result.returncode not in (0, 113):
        raise ReleaseError('bootout failed')
    if result.returncode == 113 and job(config, raw, end):
        raise ReleaseError('job still present')
    return wait_for(config, raw, absent=True, old_pid=pid, deadline=end)


def start(config, raw, old_pid):
    run([config['launchctl'], 'bootstrap', f'gui/{os.getuid()}', config['plist']], check=True)
    return wait_for(config, raw, old_pid=old_pid)


def readback(config, path, raw, sha):
    active, pid = observe(config, raw, time.monotonic() + 15)
    if not pid:
        raise ReleaseError('web listener missing')
    local = config.get('readback') == 'local'
    if local:
        app = app_path(config, sha)
        plist = plistlib.loads(raw)
        if (plist.get('WorkingDirectory') != str(app) or
                plist.get('ProgramArguments', [])[:2] != [config['node'], str(app/'server')]):
            raise ReleaseError('wrong release folder')
        if not process_alive(pid, time.monotonic() + JOB_EXIT_SECONDS):
            raise ReleaseError('web process missing')
    result = run([config['node'], Path(__file__).with_name('desktop-probe.cjs'),
                  path, app_path(config, sha), sha], timeout=90)
    if result.returncode:
        raise ReleaseError('web readback failed')
    evidence = json.loads(result.stdout)
    if evidence.get('ok') is not True or evidence.get('release_sha') != sha:
        raise ReleaseError('web readback failed')
    if local:
        if evidence.get('readback') != 'local' or evidence.get('refused') is not True:
            raise ReleaseError('anonymous refusal not confirmed')
        if (not re.fullmatch('[a-f0-9]{16}', evidence.get('build_id', '')) or
                not all(re.fullmatch('[a-f0-9]{64}', evidence.get(key, ''))
                        for key in ('assets', 'bundle', 'entry', 'startup', 'proxy'))):
            raise ReleaseError('incomplete local release hashes')
    _, after = observe(config, raw, time.monotonic() + 15)
    if after != pid or checked_plist(config)[0] != raw:
        raise ReleaseError('service changed during verification')
    return {**evidence, **active, 'uid': os.getuid(), 'plist': digest(raw), 'utc': int(time.time())}


class Switch:
    def __init__(self, path):
        self.path = path
        self.config, self.fingerprints = load_config(path)
        self.state_path = path.parent / 'transaction.json'
        self.plist = Path(self.config['plist'])

    def save(self, phase, **fields):
        self.state['phase'] = phase
        self.state['journal'].append({'phase': phase, 'utc': int(time.time()), **fields})
        atomic_write(self.state_path, json.dumps(self.state).encode(), 0o600)

    def check_inputs(self):
        if load_config(self.path)[1] != self.state['fingerprints']:
            raise ReleaseError('external inputs changed')
        if 'installed' in self.state:
            path = plistlib.loads(self.raw('old'))['ProgramArguments'][3]
            if verified_host(self.config, path) != self.state['installed']:
                raise ReleaseError('installed inputs changed')

    def check_tree(self, side):
        record = self.state[side]
        if release_digest(app_path(self.config, record['sha'])) != record['tree']:
            raise ReleaseError('release changed')

    def read(self, side):
        self.check_inputs()
        sha = self.state[side]['sha']
        local = self.config.get('readback') == 'local'
        if local:
            self.check_tree(side)
        result = readback(self.config, self.path, self.raw(side), sha)
        before = self.state.get('before')
        if before:
            keys = ['proxy']
            if not local:
                keys += ['daemon', 'runtime_sha', 'welcome', 'transcript', 'dashboard', 'design']
            elif side == 'old':
                keys.append('startup')
            if side == 'old':
                keys += ['release_sha', 'build_id', 'bundle', 'assets', 'entry', 'plist']
            elif result['bundle'] != self.state['new']['bundle']:
                raise ReleaseError('served bundle changed')
            if any(before[key] != result[key] for key in keys):
                raise ReleaseError('continuity check failed')
        self.check_inputs()
        return result

    def raw(self, side):
        return base64.b64decode(self.state[side]['plist'], validate=True)

    def prepare(self, old_sha, new_sha):
        if self.state_path.is_symlink() or self.state_path.exists() or old_sha == new_sha:
            raise ReleaseError('fresh transaction required')
        staged = json.loads(read_private_input(self.path.parent/'staged.json', content=True))
        if staged['sha'] != new_sha:
            raise ReleaseError('staged identity mismatch')
        old = app_path(self.config, old_sha)
        new = app_path(self.config, new_sha)
        raw, mode = checked_plist(self.config)
        target = descriptor(self.config, self.path, raw, old_sha, new_sha)
        self.state = {'fingerprints': self.fingerprints, 'journal': [], 'mode': mode,
                      'old': {'sha': old_sha, 'tree': release_digest(old), 'plist': base64.b64encode(raw).decode()},
                      'new': {**staged, 'plist': base64.b64encode(target).decode()}}
        host = plistlib.loads(target)['ProgramArguments'][3]
        if plistlib.loads(raw)['ProgramArguments'][2] == '--config':
            self.state['installed'] = verified_host(self.config, host)
        self.check_tree('new')
        run([self.config['node'], new/'server', '--config', host, '--validate-desktop-config'], check=True)
        self.state['before'] = self.read('old')
        command = shlex.join([sys.executable, str(new/'scripts/desktop-release.py'), 'rollback', str(self.path)])
        rollback = self.path.parent/'put-back'
        if rollback.exists() or rollback.is_symlink():
            raise ReleaseError('put-back collision')
        atomic_write(rollback, ('#!/bin/sh\nexec ' + command + '\n').encode(), 0o700)
        self.save('prepared')

    def load(self):
        self.state = json.loads(read_private_input(self.state_path, content=True))
        self.check_inputs()

    def current(self):
        raw, mode = checked_plist(self.config)
        if raw not in (self.raw('old'), self.raw('new')) or mode != self.state['mode']:
            raise ReleaseError('descriptor changed')
        active, pid = observe(self.config, raw, time.monotonic() + JOB_EXIT_SECONDS)
        return raw, active, pid

    def rollback(self):
        self.check_inputs()
        self.check_tree('old')
        raw, active, pid = self.current()
        old = self.raw('old')
        if raw != old or not pid:
            if active:
                self.save('restoring', pid=active['pid'])
                elapsed = stop(self.config, raw, active['pid'])
                self.save('stopped', elapsed_ms=elapsed)
            elif self.state['phase'] in ('stopping', 'restoring', 'active'):
                # A prior stop may have timed out after losing its job record.
                record = self.state['journal'][-1]
                previous = record.get('pid') or record.get('receipt', {}).get('pid')
                wait_for(self.config, raw, absent=True, old_pid=previous)
            self.check_inputs()
            if checked_plist(self.config) != (raw, self.state['mode']):
                raise ReleaseError('descriptor changed')
            atomic_write(self.plist, old, self.state['mode'])
            elapsed = start(self.config, old, pid)
            self.save('restarted', elapsed_ms=elapsed)
        self.save('restored', receipt=self.read('old'))

    def activate(self, restart=False):
        side = 'new' if restart else 'old'
        if self.state['phase'] != ('active' if restart else 'prepared'):
            raise ReleaseError('wrong transaction phase')
        self.check_tree('old')
        self.check_tree('new')
        before = self.read(side)
        previous = self.state['journal'][-1]['receipt'] if restart else self.state['before']
        if before['pid'] != previous['pid']:
            raise ReleaseError('previous process changed')
        raw, active, pid = self.current()
        if raw != self.raw(side) or pid != before['pid']:
            raise ReleaseError('previous identity changed')
        self.save('stopping', receipt=before)
        # A failed removal must never issue a second bootout. If the job is
        # still exiting or foreign, leave the original plist intact.
        try:
            elapsed = stop(self.config, raw, active['pid'])
        except (Exception, KeyboardInterrupt):
            if not self.current()[1] and not process_alive(pid, time.monotonic() + JOB_EXIT_SECONDS):
                self.rollback()
            raise
        try:
            self.save('stopped', elapsed_ms=elapsed)
            self.check_inputs()
            if checked_plist(self.config) != (raw, self.state['mode']):
                raise ReleaseError('descriptor changed')
            new = self.raw('new')
            atomic_write(self.plist, new, self.state['mode'])
            elapsed = start(self.config, new, pid)
            self.save('started', elapsed_ms=elapsed)
            self.save('active', receipt=self.read('new'))
        except (Exception, KeyboardInterrupt):
            self.rollback()
            raise ReleaseError('activation failed, previous release restored') from None


def lock_releases(root):
    # Each upgrade has its own transaction directory but targets the same job.
    import fcntl
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise ReleaseError('release operation already running') from None
    except OSError:
        os.close(fd)
        raise
    return fd


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    for name in ('stage', 'prepare', 'switch', 'restart', 'rollback', 'verify'):
        cmd = sub.add_parser(name)
        cmd.add_argument('config', type=Path)
        if name == 'stage':
            cmd.add_argument('repo', type=Path)
        if name == 'prepare':
            cmd.add_argument('old_sha')
        if name in ('stage', 'prepare'):
            cmd.add_argument('sha')
    args = parser.parse_args()
    os.umask(0o077)
    releases = None
    lock = acquire_config_lock(args.config)
    try:
        transaction = Switch(args.config)
        releases = lock_releases(transaction.config['release_root'])
        if args.action == 'stage':
            if any(os.path.lexists(args.config.parent / name) for name in ('transaction.json', 'staged.json', 'put-back')):
                raise ReleaseError('fresh transaction required')
            record = stage(transaction.config, args.repo, args.sha)
            atomic_write(args.config.parent/'staged.json', json.dumps(record).encode(), 0o600)
        elif args.action == 'prepare':
            transaction.prepare(args.old_sha, args.sha)
        else:
            transaction.load()
            if args.action == 'rollback':
                transaction.rollback()
            elif args.action == 'verify':
                if transaction.state['phase'] != 'active':
                    raise ReleaseError('no active switch')
                try:
                    transaction.check_tree('new')
                    previous = transaction.state['journal'][-1]['receipt']
                    receipt = transaction.read('new')
                    if receipt['pid'] != previous['pid']:
                        raise ReleaseError('unexpected process change')
                    transaction.save('active', receipt=receipt)
                except (Exception, KeyboardInterrupt):
                    transaction.rollback()
                    raise ReleaseError('verification failed, previous release restored') from None
            else:
                transaction.activate(args.action == 'restart')
        print(json.dumps({'ok': True, 'action': args.action}))
    finally:
        if releases is not None:
            os.close(releases)
        os.close(lock)


if __name__ == '__main__':
    try:
        main()
    except ReleaseError as error:
        sys.exit(str(error))
    except Exception:
        sys.exit('release operation failed, check private transaction and verify restoration')
