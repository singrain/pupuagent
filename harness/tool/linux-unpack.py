"""Unpack data only, never delegate path creation to an archive extractor."""
import os
import stat
import sys
import tarfile
import zipfile

remaining = 64 * 1024 * 1024
os.mkdir('package', 0o700)


def save(path, size, source):
    global remaining
    if not path or any(p in ('', '.', '..') for p in path.split('/')) or '\\' in path:
        raise ValueError("invalid package path")
    if size < 0 or size > remaining or size > 16 * 1024 * 1024:
        raise ValueError("invalid package size")
    target = os.path.join('package', path)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with source, open(target, 'xb') as out:
        data = source.read(size + 1)
        if len(data) != size:
            raise ValueError("size mismatch")
        out.write(data)
    remaining -= size


if sys.argv[1] == 'npm':
    with tarfile.open('archive', 'r|gz') as archive:
        for n, entry in enumerate(archive):
            if n >= 4096:
                raise ValueError("too many entries")
            if entry.isdir():
                continue
            if not entry.isfile() or not entry.name.startswith('package/'):
                raise ValueError("invalid tar entry")
            save(entry.name[8:], entry.size, archive.extractfile(entry))
else:
    with zipfile.ZipFile('archive') as archive:
        for n, entry in enumerate(archive.infolist()):
            if n >= 4096 or stat.S_ISLNK(entry.external_attr >> 16):
                raise ValueError("invalid wheel entry")
            if not entry.is_dir():
                save(entry.filename, entry.file_size, archive.open(entry))
