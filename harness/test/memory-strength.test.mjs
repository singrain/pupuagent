import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../store.mjs';

async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-memory-strength-'));
  const stores = [];
  t.after(async () => { for (const store of stores) store.memory?.close(); await rm(root, { recursive: true, force: true }); });
  return { root, async open() { const store = new AppStore(root); stores.push(store); await store.init(); return store; } };
}

const age = (store, id, strength, days) => store.memory.db
  .prepare('UPDATE facts SET strength=?, last_used_at=? WHERE id=?')
  .run(strength, new Date(Date.now() - days * 86400000).toISOString(), id);

test('a memory that actually reaches the context grows stronger', async t => {
  const areaOf = await area(t), store = await areaOf.open();
  const entry = await store.remember('构建用 pnpm', { kind: 'event' });
  assert.equal(store.memory.get(entry.id).strength, 0.5);
  store.recallMemories('构建用 pnpm');
  assert.ok(store.memory.get(entry.id).strength > 0.5);
});

test('a lookup used only for an internal check does not count as use', async t => {
  const areaOf = await area(t), store = await areaOf.open();
  const entry = await store.remember('构建用 pnpm', { kind: 'event' });
  store.recallMemories('构建用 pnpm', { track: false });
  assert.equal(store.memory.get(entry.id).strength, 0.5);
  assert.equal(store.memory.get(entry.id).lastUsedAt, null);
});

test('ninety idle days halve the strength, and it never sinks below the floor', async t => {
  const areaOf = await area(t), store = await areaOf.open();
  const half = await store.remember('九十天没用过', { kind: 'event' });
  age(store, half.id, 0.9, 90);
  store.recallMemories('九十天没用过');
  // 0.9 × 0.5 + 0.12 ≈ 0.57
  assert.ok(Math.abs(store.memory.get(half.id).strength - 0.57) < 0.02);

  const floor = await store.remember('地板测试', { kind: 'event' });
  age(store, floor.id, 0.05, 3650);
  store.recallMemories('地板测试');
  // Floor 0.2 then +0.12
  assert.ok(Math.abs(store.memory.get(floor.id).strength - 0.32) < 0.02);
});

test('relevance still outranks strength', async t => {
  const areaOf = await area(t), store = await areaOf.open();
  const fresh = await store.remember('构建用 pnpm 打包', { kind: 'event' });
  const old = await store.remember('构建', { kind: 'event' });
  age(store, fresh.id, 0.2, 0);
  age(store, old.id, 1, 0);
  const order = store.recallMemories('构建 pnpm').map(entry => entry.id);
  assert.ok(order.indexOf(fresh.id) < order.indexOf(old.id));
});
