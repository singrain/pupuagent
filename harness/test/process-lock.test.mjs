import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimHarnessProcess, releaseHarnessPid } from '../process-lock.mjs';

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'pupu-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const noWait = async () => {};

test('claims the data directory when the saved pid is gone', async t => {
  const root = tempRoot(t);
  writeFileSync(join(root, 'harness.pid'), '999999');
  const killed = [];
  await claimHarnessProcess(root, {
    pid: 1234, register: false, wait: noWait,
    isAlive: () => false,
    command: () => { throw new Error('must not inspect dead pid'); },
    kill: (...args) => killed.push(args),
  });
  assert.equal(readFileSync(join(root, 'harness.pid'), 'utf8'), '1234');
  assert.deepEqual(killed, []);
});

test('stops a live previous harness for the same root before taking over', async t => {
  const root = tempRoot(t);
  writeFileSync(join(root, 'harness.pid'), '4242');
  let live = true;
  const signals = [];
  await claimHarnessProcess(root, {
    pid: 1234, register: false, wait: noWait,
    isAlive: () => live,
    command: pid => {
      assert.equal(pid, 4242);
      return `/path/node --no-warnings /path/pupu-harness/server.mjs ${root}`;
    },
    kill: (pid, signal) => { signals.push([pid, signal]); if (signal === 'SIGTERM') live = false; },
  });
  assert.deepEqual(signals, [[4242, 'SIGTERM']]);
  assert.equal(readFileSync(join(root, 'harness.pid'), 'utf8'), '1234');
});

test('a previous harness that ignores SIGTERM is force-stopped', async t => {
  const root = tempRoot(t);
  writeFileSync(join(root, 'harness.pid'), '4242');
  let live = true;
  const signals = [];
  await claimHarnessProcess(root, {
    pid: 1234, register: false, wait: noWait,
    isAlive: () => live,
    command: () => `/path/node /path/pupu-harness/server.mjs ${root}`,
    kill: (pid, signal) => { signals.push([pid, signal]); if (signal === 'SIGKILL') live = false; },
  });
  assert.deepEqual(signals, [[4242, 'SIGTERM'], [4242, 'SIGKILL']]);
  assert.equal(readFileSync(join(root, 'harness.pid'), 'utf8'), '1234');
});

test('never signals a reused pid or an unrelated process', async t => {
  const root = tempRoot(t);
  writeFileSync(join(root, 'harness.pid'), '4242');
  const signals = [];
  await claimHarnessProcess(root, {
    pid: 1234, register: false, wait: noWait,
    isAlive: () => true,
    command: () => '/Applications/Some App.app/Contents/MacOS/SomeApp',
    kill: (...args) => signals.push(args),
  });
  assert.deepEqual(signals, []);
  assert.equal(readFileSync(join(root, 'harness.pid'), 'utf8'), '1234');
});

test('releases only its own pid file', async t => {
  const root = tempRoot(t);
  const path = join(root, 'harness.pid');
  writeFileSync(path, '1234');
  releaseHarnessPid(root, 4321);
  assert.equal(existsSync(path), true);
  releaseHarnessPid(root, 1234);
  assert.equal(existsSync(path), false);
});

test('server and bridge are wired to reclaim stale backends and release the port', () => {
  const server = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const remote = readFileSync(new URL('../remote/remote.mjs', import.meta.url), 'utf8');
  assert.match(server, /claimHarnessProcess\(root\)/);
  assert.match(server, /boardAgent\?\.close\(\);/);
  assert.match(server, /clearTimeout\(force\);\s*\n\s*process\.exit\(0\);/);
  assert.match(remote, /this\.retryLocal \?\?= setInterval/);
  assert.match(remote, /clearInterval\(this\.retryLocal\)/);
});
