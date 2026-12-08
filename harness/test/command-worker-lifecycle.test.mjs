import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The command worker owns the timer that actually kills a running command, so pausing the
// outer layers alone proves nothing. These fixtures drive the narrow lifecycle channel on
// the worker's stdin and check the kill point moves accordingly. Offline: no model, no
// network, and the command only sleeps.

const worker = join(dirname(fileURLToPath(import.meta.url)), '..', 'tool', 'command-worker.mjs');

function start(request) {
  const child = spawn(process.execPath, [worker, '--host-worker'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  const done = new Promise(resolve => child.on('close', code => resolve({ code, out })));
  child.stdin.write(`${JSON.stringify(request)}\n`);
  return {
    done,
    control: phase => child.stdin.write(`${JSON.stringify({ lifecycle: phase })}\n`),
  };
}

const elapsedSince = start => Math.round(Number(process.hrtime.bigint() - start) / 1e6);

test('without a sleep the execution budget still kills the command on time', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'pupu-cw-'));
  const at = process.hrtime.bigint();
  const run = start({ command: 'sleep 30', cwd, timeoutSeconds: 1, writableRoots: [cwd], protectedPaths: [] });
  const result = await run.done;
  const payload = JSON.parse(result.out.trim());
  assert.equal(payload.timedOut, true, 'the original protection must stay intact');
  assert.ok(elapsedSince(at) < 5000, `killed near the budget, not later (${elapsedSince(at)}ms)`);
});

test('a lifecycle sleep defers the kill instead of spending the budget', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'pupu-cw-'));
  const at = process.hrtime.bigint();
  const run = start({ command: 'sleep 30', cwd, timeoutSeconds: 1, writableRoots: [cwd], protectedPaths: [] });
  await new Promise(resolve => setTimeout(resolve, 300));
  run.control('sleep');
  await new Promise(resolve => setTimeout(resolve, 2500));   // well past the 1s budget
  run.control('wake');
  const result = await run.done;
  const payload = JSON.parse(result.out.trim());
  assert.equal(payload.timedOut, true, 'it must still be killed once the budget runs out');
  assert.ok(elapsedSince(at) > 2500, `the sleep must not count as command time (${elapsedSince(at)}ms)`);
});
