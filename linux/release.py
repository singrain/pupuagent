#!/usr/bin/env python3
"""Build a portable Linux source release from a trusted checkout."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile


def build(root, output, key=None):
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    archive = output / 'release.tar.gz'
    app = root / 'harness'
    version = json.loads((app / 'package.json').read_text())['version']
    desktop = re.search(r'^version:\s*([0-9]+\.[0-9]+\.[0-9]+)(?:\+\d+)?\s*$', (root / 'pubspec.yaml').read_text(), re.M)
    if not desktop or desktop[1] != version:
        raise ValueError('Mac and Linux package versions must match')
    files = list(app.glob('*.mjs'))
    files += [app / name for name in ('character.json', 'package.json', 'package-lock.json')]
    for folder in 'agent channels computer licenses live remote scheduler skills store tool'.split():
        files.extend(p for p in (app / folder).rglob('*') if p.is_file()
                     and not any(part.startswith('.') or part == 'node_modules'
                                 for part in p.relative_to(app).parts))
    files += [root / 'linux' / name for name in
              ('pupu', 'maintenance.py', 'pupu.service', 'pupu-update.service',
               'pupu-update.timer', 'README.md', '.env.example', 'compose.yaml')]
    files += [app / 'Dockerfile', app / '.dockerignore', root / 'LICENSE']
    with tarfile.open(archive, 'w:gz') as out:
        for file in sorted(files):
            if file.is_symlink() or not file.is_file():
                raise ValueError(f'Invalid release member {file}')
            out.add(file, str(file.relative_to(root)), recursive=False)
    # Keep the existing signed-feed names alongside the shared GitHub release asset.
    shutil.copyfile(archive, output / f'Pupu-{version}-linux.tar.gz')
    manifest = output / 'release.json'
    manifest.write_text(json.dumps(dict(
        version=version,
        sha256=hashlib.sha256(archive.read_bytes()).hexdigest())) + '\n')
    if key:
        subprocess.run(['openssl', 'dgst', '-sha256', '-sign', key,
                        '-out', output / 'release.sig', manifest], check=True)
    print(manifest.read_text().strip())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--sign', type=Path)
    args = parser.parse_args()
    build(Path(__file__).resolve().parent.parent, args.output, args.sign)
