import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('closing the desktop pipe stops only its own harness', {timeout: 20000}, async t => {
  async function start() {
    const root = await mkdtemp(join(tmpdir(), 'pupu-instance-'));
    const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], {
      stdio: ['pipe', 'pipe', 'ignore'], env: {...process.env, PUPU_REMOTE_PORT: '0'},
    });
    const exited = once(child, 'exit');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      await rm(root, {recursive:true, force:true});
    });
    const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
    const request = async (id, method) => {
      child.stdin.write(JSON.stringify({id, method, roots:[], apiKey:''}) + '\n');
      for (;;) {
        const line = await lines.next();
        assert.equal(line.done, false);
        const event = JSON.parse(line.value);
        if (event.id === id && event.result) return event.result;
        if (event.id === id && event.error) throw Error(event.error);
      }
    };
    await request(1, 'init');
    return {child, request, exited};
  }
  const first = await start(), second = await start();
  first.child.stdin.end();
  assert.deepEqual(await first.exited, [0, null]);
  assert.deepEqual((await second.request(2, 'list_memories')).items, []);
  second.child.stdin.end();
  assert.deepEqual(await second.exited, [0, null]);
});
