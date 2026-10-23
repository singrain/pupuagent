import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { AppStore } from '../store.mjs';

test('real app protocol migrates, lists, edits, resolves source, rejects stale edits and forgets without model access', { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-memory-server-'));
  await writeFile(join(root, 'memory.json'), JSON.stringify([{ id: 'legacy', text: '喜欢蓝色' }]));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], { stdio: ['pipe','pipe','pipe'], env: { ...process.env, PUPU_REMOTE_PORT: '0' } });
  t.after(async () => { child.kill(); await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve)); await rm(root, { recursive: true, force: true }); });
  const pending = new Map(); let sequence = 0, stderr = ''; child.stderr.on('data', b => stderr += b);
  createInterface({ input: child.stdout }).on('line', line => {
    const event = JSON.parse(line);
    if (event.id && pending.has(event.id) && (event.result || event.error)) { pending.get(event.id)(event); pending.delete(event.id); }
  });
  const rpc = (method, args = {}) => new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => reject(Error(`RPC_TIMEOUT ${method}: ${stderr.slice(-300)}`)), 8000);
    pending.set(id, e => { clearTimeout(timer); e.error ? reject(Error(e.error)) : resolve(e.result); });
    child.stdin.write(JSON.stringify({ id, method, ...args }) + '\n');
  });
  await rpc('init', { roots: [], apiKey: '' });
  let items = (await rpc('list_memories')).items;
  assert.equal(items[0].id, 'legacy');
  assert.equal((await rpc('memory_source', { memoryId: 'legacy' })).available, false);
  await rpc('edit_memory', { memoryId: 'legacy', revision: 1, action: 'update', text: '喜欢绿色', scope: 'Pupu' });
  items = (await rpc('list_memories', { query: '绿色' })).items;
  assert.equal(items.length, 1); assert.equal(items[0].scope, 'Pupu');
  assert.match((await rpc('memory_source', { memoryId: items[0].id })).text, /喜欢绿色/);
  await assert.rejects(rpc('edit_memory', { memoryId: items[0].id, revision: 1, action: 'forget' }), /已更新/);
  await rpc('edit_memory', { memoryId: items[0].id, revision: 2, action: 'pin', pinned: true });
  items = (await rpc('list_memories')).items;
  assert.equal(items[0].pinned, true);
  await rpc('edit_memory', { memoryId: items[0].id, revision: 3, action: 'forget' });
  assert.deepEqual((await rpc('list_memories')).items, []);
  const store = new AppStore(root); await store.init(); assert.deepEqual(store.memories, []); store.memory.close();
});
