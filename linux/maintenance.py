"""Portable snapshots, interactive GitHub updates and signed unattended updates."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import urlopen

NODE = '24.14.0'
BUILDS = {
    'x86_64': ('x64', '41cd79bb7877c81605a9e68ec4c91547774f46a40c67a17e34d7179ef11729df'),
    'aarch64': ('arm64', 'e7adfca03d9173276114a6f2219df1a7d25e1bfd6bbd771d3f839118a2053094'),
}


def download(url, path, limit, expected=None):
    digest = hashlib.sha256()
    with urlopen(url, timeout=60) as response, path.open('xb') as out:
        if not response.geturl().startswith('https://'):
            raise ValueError('Only HTTPS downloads are supported')
        while chunk := response.read(1024 * 1024):
            limit -= len(chunk)
            if limit < 0:
                raise ValueError('Download exceeds limit')
            digest.update(chunk)
            out.write(chunk)
    if expected and digest.hexdigest() != expected:
        raise ValueError('Download checksum mismatch')


def runtime(stage):
    arch, checksum = BUILDS[platform.machine()]
    archive = stage.parent / 'node.tar.xz'
    url = f'https://nodejs.org/dist/v{NODE}/node-v{NODE}-linux-{arch}.tar.xz'
    download(url, archive, 100 << 20, checksum)
    dest = stage / 'node'
    dest.mkdir()
    subprocess.run(['tar', '-xJf', archive, '--no-same-owner', '--strip-components=1',
                    '-C', dest], check=True)
    node = dest / 'bin/node'
    subprocess.run([node, '-e', f'process.exit(process.arch === "{arch}" ? 0 : 1)'], check=True)
    return node


def unpack(archive, dest, roots):
    # Never let archive owners, links, devices or absolute paths reach the host.
    with tarfile.open(archive, 'r:gz') as src:
        for item in src:
            name = Path(item.name)
            if not name.parts or name.parts[0] not in roots or '..' in name.parts or name.is_absolute():
                raise ValueError('Unexpected archive path')
            target = dest / name
            if item.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif item.isreg():
                target.parent.mkdir(parents=True, exist_ok=True)
                with src.extractfile(item) as stream, target.open('xb') as out:
                    shutil.copyfileobj(stream, out)
                target.chmod(0o700 if item.mode & 0o111 else 0o600)
            else:
                raise ValueError('Links and special files are not supported')


def snapshot(data, config, output):
    # Read only a stopped instance so SQLite files and channel cursors agree.
    if output.resolve().is_relative_to(data.resolve()):
        raise ValueError('Choose a destination outside the data directory')
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        path = Path(temp) / 'snapshot.tar.gz'
        with tarfile.open(path, 'w:gz', dereference=True) as out:
            for file in [config, data, *data.rglob('*')]:
                if file == data / 'control.sock' and file.is_socket():
                    continue
                if file.is_symlink() or not (file.is_file() or file.is_dir()):
                    raise ValueError('Backup requires regular files and directories')
                name = 'pupu.env' if file == config else Path('data') / file.relative_to(data)
                out.add(file, str(name), recursive=False)
        path.chmod(0o600)
        os.link(path, output)
    print(f'Backup saved to {output}', flush=True)


def replace_data(app, archive):
    data = app.DATA
    if data.is_symlink() or app.CONFIG.is_symlink():
        raise ValueError('Refusing redirected restore paths')
    owner = data.stat()
    with tempfile.TemporaryDirectory(dir=data.parent) as temp:
        stage = Path(temp)
        unpack(archive, stage, {'data', 'pupu.env'})
        config = stage / 'pupu.env'
        new = stage / 'data'
        if not config.is_file() or not (new / 'instance.sqlite').is_file() or (new / 'control.sock').exists():
            raise ValueError('Incomplete Pupu backup')
        # DynamicUser IDs can differ across hosts or be mapped to nobody at rest.
        for p in [new, *new.rglob('*')]:
            os.chown(p, owner.st_uid, owner.st_gid)
            if p.is_dir():
                p.chmod(0o700)
        with tempfile.TemporaryDirectory(dir=app.CONFIG.parent) as etc:
            cfg = Path(etc) / 'pupu.env'
            shutil.copyfile(config, cfg)
            cfg.chmod(0o600)
            data.rename(stage / 'old')
            try:
                new.rename(data)
                cfg.replace(app.CONFIG)
            except BaseException:
                if data.exists():
                    data.rename(new)
                (stage / 'old').rename(data)
                raise


@contextlib.contextmanager
def stopped(app):
    if json.loads(app.control('status')).get('busy'):
        raise RuntimeError('Pupu is busy. Retry when idle')
    app.system('stop', app.SERVICE)
    try:
        yield
    except BaseException:
        app.system('start', app.SERVICE)
        app.wait_ready()
        raise


def backups(app):
    path = app.HOME.parent / 'pupu-backups'
    path.mkdir(mode=0o700, exist_ok=True)
    if path.is_symlink() or path.stat().st_mode & 0o077 or path.stat().st_uid != os.geteuid():
        raise RuntimeError('Backup directory must be private')
    return path / (time.strftime('%Y%m%d-%H%M%S') + f'-{time.time_ns()}.tar.gz')


def backup(app, output=None):
    output = output or backups(app)
    with stopped(app):
        snapshot(app.DATA, app.CONFIG, output)
    app.system('start', app.SERVICE)
    app.wait_ready()


def activate(app, candidate=None, archive=None):
    # Keep the old release on disk until the new service answers the private socket.
    saved = backups(app)
    previous = app.HOME.parent / 'pupu-previous'
    if archive and (archive.is_symlink() or not archive.is_file()):
        raise ValueError('Expected a trusted regular backup file')
    if not archive and os.path.lexists(previous) and (previous.is_symlink()
            or (previous / '.installer').read_text() != app.MARK):
        raise RuntimeError('Refusing to replace an unmanaged rollback directory')
    with stopped(app):
        snapshot(app.DATA, app.CONFIG, saved)
        if archive:
            replace_data(app, archive)
        else:
            # A failed recovery must never let staging cleanup discard the active release.
            old = app.HOME.parent / 'pupu-recovery'
            if os.path.lexists(old):
                raise RuntimeError('A recovery release already exists. Inspect it before updating')
            app.HOME.rename(old)
            try:
                candidate.rename(app.HOME)
            except BaseException:
                old.rename(app.HOME)
                raise
        try:
            app.system('start', app.SERVICE)
            app.wait_ready()
        except BaseException:
            app.system('stop', app.SERVICE)
            if not archive:
                app.HOME.rename(candidate)
                old.rename(app.HOME)
            replace_data(app, saved)
            raise
    if not archive:
        if previous.exists():
            previous.rename(candidate.parent / 'obsolete')
        old.rename(previous)
    print('Pupu ready')


def version(home):
    return json.loads((home / 'app/package.json').read_text())['version']


def release(channel, key, tmp):
    if not channel.startswith('https://'):
        raise ValueError('Expected an HTTPS release directory')
    manifest = tmp / 'release.json'
    signature = tmp / 'release.sig'
    for file in (manifest, signature):
        download(channel + '/' + file.name, file, 65536)
    subprocess.run(['openssl', 'dgst', '-sha256', '-verify', key, '-signature',
                    signature, manifest], check=True)
    info = json.loads(manifest.read_text())
    if (not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', info['version'])
            or not re.fullmatch('[a-f0-9]{64}', info['sha256'])):
        raise ValueError('Invalid release manifest')
    return info


REPO = 'singrain/pupuagent'


def github_release(tmp):
    metadata = tmp / 'github.json'
    try:
        download(f'https://api.github.com/repos/{REPO}/releases/latest', metadata, 2 << 20)
    except HTTPError as error:
        if error.code in (403, 429):
            raise RuntimeError('GitHub API unavailable or rate limited. Try again later') from error
        raise
    data = json.loads(metadata.read_text())
    tag = data['tag_name']
    if data.get('draft') or data.get('prerelease') or not re.fullmatch(r'v?[0-9]+\.[0-9]+\.[0-9]+', tag):
        raise ValueError('Expected a stable GitHub release')
    target = tag.removeprefix('v')
    name = f'Pupu-{target}-linux.tar.gz'
    assets = [item for item in data['assets'] if item['name'] == name]
    if not assets:
        return target, None
    if len(assets) != 1 or assets[0].get('state') != 'uploaded':
        raise ValueError('Incomplete or ambiguous Linux release')
    digest = assets[0].get('digest') or ''
    if not re.fullmatch('sha256:[a-f0-9]{64}', digest):
        raise ValueError('No valid GitHub SHA-256 digest for the Linux package')
    return target, {'url':f'https://github.com/{REPO}/releases/download/{tag}/{name}',
                    'sha256':digest[7:]}


def confirm_release(target):
    try:
        answer = input(f'Download and install unsigned Pupu {target} from GitHub {REPO}? [y/N] ')
    except EOFError:
        return False
    return answer.strip().lower() in ('y', 'yes')


def extract_release(tmp, info, target):
    path = tmp / 'release.tar.gz'
    download(info['url'], path, 100 << 20, info['sha256'])
    unpack(path, tmp, {'harness', 'linux', 'LICENSE'})
    if json.loads((tmp / 'harness/package.json').read_text())['version'] != target:
        raise ValueError('Release version mismatch')
    return tmp / 'linux'


def update(app, check, checkout=None, signed=False):
    current = version(app.HOME)
    with tempfile.TemporaryDirectory(dir=app.HOME.parent, prefix='.pupu-update-') as tmp:
        tmp = Path(tmp)
        if checkout:
            source = checkout.resolve() / 'linux'
            target = json.loads((source.parent / 'harness/package.json').read_text())['version']
        elif signed:
            etc = app.CONFIG.parent
            for path in (etc, etc / 'channel', etc / 'release.pem'):
                if path.is_symlink() or path.stat().st_uid != os.geteuid() or path.stat().st_mode & 0o022:
                    raise ValueError('The release channel and key must be operator controlled')
            channel = (etc / 'channel').read_text().strip().rstrip('/')
            info = release(channel, etc / 'release.pem', tmp)
            info['url'] = channel + '/release.tar.gz'
            target = info['version']
        else:
            target, info = github_release(tmp)
            if info is None:
                print(f'Installed {current}. GitHub {target} has no Linux package yet.')
                return
        print(f'Installed {current}, candidate {target}')
        newer = tuple(map(int, target.split('.'))) > tuple(map(int, current.split('.')))
        if check or (not checkout and not newer):
            print('Update available' if newer else 'No newer version')
            return
        if not checkout:
            if not signed and not confirm_release(target):
                print('Update cancelled')
                return
            source = extract_release(tmp, info, target)
        candidate = tmp / 'next'
        candidate.mkdir()
        app.prepare(candidate, app.runtime(candidate), source)
        if version(candidate) != target or (candidate / app.SERVICE).read_bytes() != app.UNIT.read_bytes():
            raise RuntimeError('Version or unit mismatch. Manual migration required')
        activate(app, candidate=candidate)


def rollback(app):
    previous = app.HOME.parent / 'pupu-previous'
    if (previous.is_symlink() or (previous / '.installer').read_text() != app.MARK
            or (previous / app.SERVICE).read_bytes() != app.UNIT.read_bytes()):
        raise RuntimeError('Invalid rollback release')
    with tempfile.TemporaryDirectory(dir=app.HOME.parent) as tmp:
        candidate = Path(tmp) / 'next'
        previous.rename(candidate)
        try:
            activate(app, candidate=candidate)
        except BaseException:
            if candidate.exists():
                candidate.rename(previous)
            raise


if __name__ == '__main__':
    # Run the bootstrap from a trusted checkout without elevating the download step.
    import argparse
    parser = argparse.ArgumentParser(description='Install the latest Linux release from GitHub')
    parser.add_argument('action', choices=['install'])
    parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory)
        target, info = github_release(tmp)
        if not info:
            raise SystemExit(f'GitHub {target} has no Linux package yet.')
        if confirm_release(target):
            source = extract_release(tmp, info, target)
            subprocess.run(['sudo', '/usr/bin/python3', '-I', source / 'pupu', 'install'], check=True)
