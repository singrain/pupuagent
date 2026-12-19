"""Exercise the installer without touching system paths or requiring root."""
import importlib.machinery
import importlib.util
import os
import hashlib
import io
import tarfile
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

loader = importlib.machinery.SourceFileLoader('installer', str(Path(__file__).with_name('pupu')))
spec = importlib.util.spec_from_loader(loader.name, loader)
pupu = importlib.util.module_from_spec(spec)
loader.exec_module(pupu)


class InstallerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.node = shutil.which('node')
        self.child = None
        self.addCleanup(self.stop)
        for item in (
            patch.multiple(pupu, HOME=root/'opt/pupu', CLI=root/'bin/pupu',
                           CONFIG=root/'etc/pupu.env', UNIT=root/'pupu.service', DATA=root/'data',
                           system=self.system, runtime=self.runtime),
            patch.object(pupu.pwd, 'getpwnam', side_effect=KeyError),
            patch.object(pupu.subprocess, 'run', side_effect=self.run_command),
        ):
            item.start()
            self.addCleanup(item.stop)

    def runtime(self, stage):
        (stage/'node/bin').mkdir(parents=True)
        (stage/'node/bin/node').symlink_to(self.node)
        return self.node

    def stop(self):
        if self.child:
            self.child.terminate()
            self.child.wait(timeout=10)
            self.child = None

    def system(self, action, *args, **kwargs):
        if action == 'show':
            return subprocess.CompletedProcess([], 0, 'not-found')
        if action in ('enable', 'start'):
            self.assertIn('DynamicUser=yes', pupu.UNIT.read_text())
            self.assertEqual(pupu.CONFIG.stat().st_mode & 0o777, 0o600)
            self.child = subprocess.Popen(
                [pupu.HOME/'node/bin/node', 'server.mjs', '--headless'], cwd=pupu.HOME/'app',
                env=dict(PATH=os.environ['PATH'], HOME=str(pupu.DATA.parent),
                         PUPU_DATA_DIR=str(pupu.DATA), PUPU_REMOTE_PORT='0'),
                stdout=subprocess.DEVNULL)
        if action in ('disable', 'stop'):
            self.stop()

    def run_command(self, args, cwd=None, check=True, **kwargs):
        if args[0] == 'openssl':
            return subprocess.check_call(args, stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        if args[-1] == 'bin/cloudflared':
            self.assertTrue((cwd/'tool/linux-cloudflared.py').is_file())
            return
        if args[0] == 'npm':
            self.assertIn('--ignore-scripts', args)
            (cwd/'node_modules').symlink_to(pupu.SOURCE.parent/'harness/node_modules')
        else:
            self.assertEqual(args[1], '--check')
            self.assertEqual(subprocess.call(args, cwd=cwd), 0)

    def test_round_trip(self):
        pupu.install()
        self.assertEqual(len(pupu.control('pair')), 12)
        self.assertEqual(len(pupu.control('admin')), 12)
        with self.assertRaises(RuntimeError):
            pupu.install()
        (pupu.DATA/'keep').write_text('saved')
        pupu.CONFIG.write_text('PUPU_REMOTE_PORT=39432')
        pupu.uninstall()
        for path in [pupu.HOME, pupu.CLI, pupu.UNIT]:
            self.assertFalse(os.path.lexists(path))
        self.assertEqual((pupu.DATA/'keep').read_text(), 'saved')
        pupu.install()
        self.assertEqual(pupu.CONFIG.read_text(), 'PUPU_REMOTE_PORT=39432')
        pupu.uninstall()

    def test_backup_restore_and_rejected_archive(self):
        pupu.install()
        ops = pupu.maintenance
        marker = pupu.DATA/'workspace'/'marker'
        marker.write_text('before')
        credentials = pupu.DATA/'migration-fixture.json'
        credentials.write_text('private')
        archive = pupu.DATA.parent/'backup.tar.gz'
        ops.backup(pupu, archive)
        self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
        with tarfile.open(archive) as saved:
            self.assertNotIn('data/control.sock', saved.getnames())
        credentials.unlink()
        marker.write_text('after')
        pupu.CONFIG.write_text('changed')
        ops.activate(pupu, archive=archive)
        self.assertEqual(marker.read_text(), 'before')
        self.assertNotEqual(pupu.CONFIG.read_text(), 'changed')
        self.assertEqual(credentials.read_text(),'private')
        self.assertEqual(credentials.stat().st_mode & 0o777,0o600)
        bad = archive.with_name('bad.tar.gz')
        with tarfile.open(bad, 'w:gz') as out:
            out.addfile(tarfile.TarInfo('data/../../outside'), io.BytesIO())
        with self.assertRaises(ValueError):
            ops.activate(pupu, archive=bad)
        self.assertEqual(marker.read_text(), 'before')
        self.assertTrue(json.loads(pupu.control('status'))['ready'])

    def test_upgrade_and_rollback(self):
        pupu.install()
        ops = pupu.maintenance
        (pupu.HOME/'app/package.json').write_text('{"type":"module","version":"0.0.1"}')
        ops.update(pupu, False, pupu.SOURCE.parent)
        self.assertNotEqual(ops.version(pupu.HOME), '0.0.1')
        ops.rollback(pupu)
        self.assertEqual(ops.version(pupu.HOME), '0.0.1')
        self.assertTrue(json.loads(pupu.control('status'))['ready'])

    def test_failed_upgrade_restores_data(self):
        pupu.install()
        marker = pupu.DATA/'workspace'/'marker'
        marker.write_text('before')
        ready = pupu.wait_ready
        def fail():
            if marker.read_text() == 'before' and not getattr(fail,'called',False):
                fail.called = True
            else:
                return ready()
            marker.write_text('damaged')
            raise RuntimeError('bad candidate')
        with patch.object(pupu, 'wait_ready', side_effect=fail):
            with self.assertRaisesRegex(RuntimeError, 'bad candidate'):
                pupu.maintenance.update(pupu, False, pupu.SOURCE.parent)
        ready()
        self.assertEqual(marker.read_text(), 'before')

    def test_signed_updates_reject_tampering_and_skip_same_version(self):
        from release import build
        pupu.install()
        ops = pupu.maintenance
        root = pupu.DATA.parent
        key = root/'key'
        dist = root/'dist'
        channel = pupu.CONFIG.parent/'channel'
        channel.write_text('https://example.test/linux')
        public = channel.with_name('release.pem')
        subprocess.check_call(['openssl','genrsa','-out',key,'2048'], stderr=subprocess.DEVNULL)
        subprocess.check_call(['openssl','rsa','-in',key,'-pubout','-out',public],
                              stderr=subprocess.DEVNULL)
        build(pupu.SOURCE.parent, dist, key)
        def fetch(url, **kwargs):
            return (dist/Path(url).name).open('rb')
        class Response:
            def __init__(self, url, **kwargs):
                self.input = fetch(url)
                self.geturl = lambda: url
                self.read = self.input.read
            def __enter__(self):
                return self
            def __exit__(self, *args):
                self.input.close()
        with patch.object(ops, 'urlopen', Response):
            pid = self.child.pid
            ops.update(pupu, False, signed=True)
            self.assertEqual(pid, self.child.pid)
            manifest = dist/'release.json'
            original = manifest.read_bytes()
            manifest.write_bytes(original+b' ')
            with self.assertRaises(subprocess.CalledProcessError):
                ops.update(pupu, False, signed=True)
            manifest.write_bytes(original)
            (pupu.HOME/'app/package.json').write_text('{"type":"module","version":"0.0.1"}')
            package = dist/'release.tar.gz'
            package.rename(dist/'saved')
            package.write_bytes(b'invalid')
            with self.assertRaisesRegex(ValueError, 'checksum'):
                ops.update(pupu, False, signed=True)
            self.assertEqual(pid, self.child.pid)
            (dist/'saved').replace(package)
            ops.update(pupu, False, signed=True)
            self.assertNotEqual(pid, self.child.pid)

    def test_github_manual_release(self):
        from release import build
        pupu.install()
        ops = pupu.maintenance
        dist = pupu.DATA.parent/'public'
        build(pupu.SOURCE.parent, dist)
        version = ops.version(pupu.HOME)
        name = f'Pupu-{version}-linux.tar.gz'
        payload = (dist/name).read_bytes()
        digest = 'sha256:' + hashlib.sha256(payload).hexdigest()
        asset = dict(name=name, digest=digest, state='uploaded')
        data = dict(tag_name='v'+version, assets=[asset])
        requests = []

        def response(url, **kwargs):
            requests.append(url)
            if url.endswith('/releases/latest'):
                content = json.dumps(data).encode()
            else:
                self.assertEqual(url, f'https://github.com/singrain/pupuagent/releases/download/v{version}/{name}')
                content = payload
            stream = io.BytesIO(content)
            stream.geturl = lambda: url
            return stream

        with patch.object(ops, 'urlopen', response), patch('builtins.input') as ask:
            pid = self.child.pid
            ops.update(pupu, False)
            ask.assert_not_called()
            (pupu.HOME/'app/package.json').write_text('{"type":"module","version":"0.0.1"}')
            ops.update(pupu, True)
            data['assets'] = [{'name':'Mac.dmg'}]
            ops.update(pupu, False)
            data['assets'] = [asset]
            asset['digest'] = None
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                ops.update(pupu, False)
            asset['digest'] = digest
            ask.assert_not_called()
            ask.return_value = 'n'
            ops.update(pupu, False)
            ask.assert_called_once()
            self.assertTrue(all(url.endswith('/releases/latest') for url in requests))
            ask.return_value = 'yes'
            asset['digest'] = 'sha256:' + '0'*64
            with self.assertRaisesRegex(ValueError, 'checksum'):
                ops.update(pupu, False)
            self.assertEqual(pid, self.child.pid)
            asset['digest'] = digest
            ops.update(pupu, False)
            self.assertEqual(ops.version(pupu.HOME), version)
            self.assertNotEqual(pid, self.child.pid)

    def test_timer_never_falls_back_to_github(self):
        pupu.install()
        self.assertIn('pupu update --signed', (pupu.HOME/'pupu-update.service').read_text())
        with patch.object(pupu.maintenance, 'github_release') as github:
            with self.assertRaises(FileNotFoundError):
                pupu.maintenance.update(pupu, False, signed=True)
            github.assert_not_called()

    def test_timer_ownership(self):
        pupu.install()
        with patch.object(pupu.maintenance, 'update'), patch.dict('sys.modules', {pupu.__name__:pupu}):
            pupu.automatic(True)
            timer = pupu.UNIT.parent/'pupu-update.timer'
            self.assertTrue(timer.is_symlink())
            pupu.automatic(False)
            self.assertFalse(timer.exists())
            timer.write_text('foreign')
            with self.assertRaises(RuntimeError):
                pupu.automatic(True)
            self.assertEqual(timer.read_text(), 'foreign')

    def test_snapshot_rejects_links_and_existing_files(self):
        pupu.install()
        archive = pupu.DATA.parent/'backup.tar.gz'
        archive.write_bytes(b'existing')
        with self.assertRaises(FileExistsError):
            pupu.maintenance.backup(pupu, archive)
        self.assertEqual(archive.read_bytes(), b'existing')
        (pupu.DATA/'outside').symlink_to(pupu.CONFIG)
        with self.assertRaises(ValueError):
            pupu.maintenance.backup(pupu)
        self.assertTrue(json.loads(pupu.control('status'))['ready'])

    def test_busy_skips_restart(self):
        pupu.install()
        pid = self.child.pid
        with patch.object(pupu, 'control', return_value='{"busy":true}'):
            with self.assertRaisesRegex(RuntimeError, 'busy'):
                pupu.maintenance.backup(pupu)
        self.assertEqual(self.child.pid, pid)

    def test_rollback(self):
        with patch.object(pupu, 'wait_ready', side_effect=RuntimeError('startup failed')):
            with self.assertRaisesRegex(RuntimeError, 'startup failed'):
                pupu.install()
        self.assertIsNone(self.child)
        for path in [pupu.HOME, pupu.CLI, pupu.UNIT]:
            self.assertFalse(os.path.lexists(path))

    def test_manual_install_is_untouched(self):
        pupu.HOME.mkdir(parents=True)
        pupu.UNIT.write_text('manual')
        with self.assertRaises(RuntimeError):
            pupu.install()
        with self.assertRaises((RuntimeError, FileNotFoundError)):
            pupu.uninstall()
        self.assertEqual(pupu.UNIT.read_text(), 'manual')


if __name__ == '__main__':
    unittest.main()
