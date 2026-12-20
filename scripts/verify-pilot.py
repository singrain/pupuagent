#!/usr/bin/env python3
"""Fail closed on incompatible binaries, developer paths, or packaged user state."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys

app = Path(sys.argv[1]).resolve()
root = Path(__file__).resolve().parent.parent
info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
assert info['LSMinimumSystemVersion'] == '15.0', 'Unexpected minimum OS'
programs = ['Contents/MacOS/pupu', 'Contents/Frameworks/App.framework/App',
            'Contents/Resources/pupu-runtime/node', 'Contents/Resources/pupu-runtime/cloudflared']
architectures = {}
for relative in programs:
    arches = subprocess.check_output(['/usr/bin/lipo', '-archs', str(app / relative)], text=True).strip()
    assert arches == 'arm64', f'Unexpected architecture: {relative}: {arches}'
    architectures[relative] = arches

driver = app / 'Contents/Resources/pupu-harness/node_modules/@amaster.ai/pi-computer-use-cua-driver-darwin-universal/bin/CuaDriver.app'
driver_manifest = json.loads((app / 'Contents/Resources/pupu-harness/licenses/computer-use-runtime.json').read_text())
for relative, expected in driver_manifest['files'].items():
    assert hashlib.sha256((driver / relative).read_bytes()).hexdigest() == expected, f'Driver changed: {relative}'
subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(driver)], check=True)
signature = subprocess.run(['/usr/bin/codesign', '-dv', '--verbose=4', str(driver)], capture_output=True, text=True, check=True)
assert f"TeamIdentifier={driver_manifest['teamId']}" in signature.stderr, 'Unexpected driver signer'

private_prefixes = [str(root).encode(), str(Path.home()).encode()]
for extra in os.environ.get('PUPU_PRIVATE_PREFIXES', '').split(os.pathsep):
    if extra:
        private_prefixes.append(extra.encode())
forbidden = {'.env', 'api-key.txt', 'active-session.json', 'remote-devices.json',
             'remote-access.json', 'tasks.json', 'task-counters.json', 'tasks-archive.json',
             'memory.json', 'session-history.json',
             'operation-trust.json', 'codex-collaboration.json'}
files = []
for path in sorted(app.rglob('*')):
    if not path.is_file() or path.is_symlink():
        continue
    relative = str(path.relative_to(app))
    assert path.name not in forbidden, f'Unexpected user-state filename: {relative}'
    digest = hashlib.sha256()
    tail = b''
    with path.open('rb') as stream:
        while chunk := stream.read(1024 * 1024):
            window = tail + chunk
            assert not any(prefix in window for prefix in private_prefixes), f'Developer path in: {relative}'
            tail = window[-max(map(len, private_prefixes)):]
            digest.update(chunk)
    files.append({'path': relative, 'sha256': digest.hexdigest(), 'bytes': path.stat().st_size})
manifest = {
    'product': 'Pupu', 'version': info['CFBundleShortVersionString'],
    'build': info['CFBundleVersion'],
    'commit': subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip(),
    'platform': 'Apple Silicon; macOS 15+', 'architectures': architectures,
    'signing': 'ad-hoc outer application; not notarized; upstream driver signature preserved',
    'checks': {'knownDeveloperPrefixes': 'zero matches', 'userStateFilenames': 'zero matches'},
    'limitations': ['No clean-machine or second-Mac acceptance performed',
                    'Filename and known-prefix checks are not an exhaustive secret audit'],
    'files': files,
}
Path(sys.argv[2]).write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
print(f'Pilot verified: {len(files)} regular files; arm64; macOS 15; no known private prefixes')
