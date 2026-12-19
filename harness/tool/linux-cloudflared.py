"""Install the verified Quick Tunnel client into a fresh Linux release."""
import hashlib
from pathlib import Path
import platform
import sys
from urllib.request import urlopen

VERSION = '2026.12.2'
BUILDS = {
    'x86_64': ('amd64', '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'),
    'aarch64': ('arm64', '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'),
}


def install(target, machine):
    arch, expected = BUILDS[machine]
    url = f'https://github.com/cloudflare/cloudflared/releases/download/{VERSION}/cloudflared-linux-{arch}'
    target.parent.mkdir(exist_ok=True)
    digest = hashlib.sha256()
    with urlopen(url, timeout=60) as response, target.open('xb') as output:
        while chunk := response.read(1024 * 1024):
            digest.update(chunk)
            output.write(chunk)
    if digest.hexdigest() != expected:
        target.unlink()
        raise RuntimeError('cloudflared checksum mismatch')
    target.chmod(0o755)


if __name__ == '__main__':
    install(Path(sys.argv[1]), platform.machine())
