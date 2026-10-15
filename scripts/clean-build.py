#!/usr/bin/env python3
"""Remove only this project's regenerable output. Never touch source or the SDK."""
import json
import shutil
from pathlib import Path

root = Path(__file__).resolve().parent.parent
latest = root / 'build/macos/Build/Products/Release/pupu.app'
if not latest.is_dir():
    raise SystemExit('No latest pupu.app: refusing cleanup until a build succeeds.')

removed = 0

def remove(path):
    global removed
    path = Path(path)
    if not path.exists() and not path.is_symlink():
        return
    if not (path.is_relative_to(root / 'build') or path.is_relative_to(root / '.dev')):
        raise RuntimeError(f'Outside generated output: {path}')
    if path.is_symlink() or path.is_file():
        path.unlink()
    else:
        shutil.rmtree(path)
    removed += 1

# Retain just the latest app in Xcode Products, not duplicate debug/profile apps.
products = latest.parent.parent
for mode in products.iterdir():
    if mode.name != 'Release':
        remove(mode)
    else:
        for child in mode.iterdir():
            if child.name != 'pupu.app':
                remove(child)
for child in (root / 'build/macos').iterdir():
    if child.name != 'Build':
        remove(child)
for child in (root / 'build/macos/Build').iterdir():
    if child.name != 'Products':
        remove(child)
for child in (root / 'build').iterdir():
    if child.name != 'macos':
        remove(child)
for directory in [root / '.dev/tmp', root / '.dev/pub-cache/_temp']:
    if directory.exists():
        for child in directory.iterdir():
            remove(child)

# The initial offline cache was seeded from the user's cache. Keep only packages
# referenced by this app or the Flutter toolchain; remove unrelated copies.
keep = {}
for config in [root / '.dart_tool/package_config.json', root / '.dev/flutter/packages/flutter_tools/.dart_tool/package_config.json']:
    if not config.exists():
        continue
    for package in json.loads(config.read_text())['packages']:
        uri = package['rootUri'].rstrip('/')
        if '/hosted/' in uri:
            domain, version = uri.split('/hosted/')[-1].split('/')[:2]
            keep.setdefault(domain, set()).add(version)
hosted = root / '.dev/pub-cache/hosted'
if keep and hosted.exists():
    for domain in hosted.iterdir():
        if not domain.is_dir():
            continue
        if domain.name not in keep:
            remove(domain)
            continue
        for child in domain.iterdir():
            if child.is_dir() and not child.name.startswith('.') and child.name not in keep[domain.name]:
                remove(child)
    hashes = root / '.dev/pub-cache/hosted-hashes'
    if hashes.exists():
        for domain in hashes.iterdir():
            if domain.name not in keep:
                remove(domain)
                continue
            for child in domain.iterdir():
                if child.name.removesuffix('.sha256') not in keep[domain.name]:
                    remove(child)
print(f'Cleaned {removed} generated items; kept the latest pupu.app and reusable toolchain caches.')
