import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/// Init sent at startup must be answered.
///
/// The old bug: reading stdin ran before async init, so early requests were handed
/// to an unready handler and swallowed by `if (!ready) return;`.
/// The front end waited on preparing until timeout.
///
/// No error, no log, the request just vanished. So the test checks one question has
/// one answer, not speed.
test('a request written before startup finishes still gets answered', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-startup-init-'));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], {
    stdio: ['pipe', 'pipe', 'pipe'],
    // Stretch startup to see the window: an empty data dir is ready in ms,
    // otherwise the test always passes (false green).
    env: { ...process.env, PUPU_REMOTE_PORT: '0', PUPU_STARTUP_DELAY_MS: '800' },
  });
  t.after(async () => {
    child.kill();
    await new Promise(resolve => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
    await rm(root, { recursive: true, force: true });
  });

  // Write the request first, then check output; the other order can't catch early requests.
  const id = 1;
  child.stdin.write(JSON.stringify({ id, method: 'init', roots: [], apiKey: '' }) + '\n');

  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });

  const answer = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`init 没有回应：${stderr.slice(-400)}`)),
      20000,
    );
    let buffer = '';
    child.stdout.on('data', chunk => {
      buffer += chunk;
      for (const line of buffer.split('\n').slice(0, -1)) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.id === id && (event.result || event.error)) {
          clearTimeout(timer);
          resolve(event);
        }
      }
      buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`server 提前退出（${code}）：${stderr.slice(-400)}`));
    });
  });

  assert.ok(answer.result, `init 应当成功，实际：${JSON.stringify(answer.error)}`);
});
