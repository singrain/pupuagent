import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scheduler } from '../scheduler/scheduler.mjs';

async function scheduler() {
  const root = await mkdtemp(join(tmpdir(), 'pupu-trigger-'));
  const s = new Scheduler(root);
  await s.init();
  return s;
}

// A reminder that doesn't call a model; only checks state flow.
async function reminder(s, { dueInMinutes = 60 } = {}) {
  return s.create({
    kind: 'reminder',
    title: '测试提醒',
    text: '这条只是用来验证触发',
    dueAt: new Date(Date.now() + dueInMinutes * 60_000).toISOString(),
  });
}

test('触发把还没到点的提醒提前跑掉', async () => {
  const s = await scheduler();
  const task = await reminder(s);
  const before = s.tasks.find(t => t.id === task.id);
  assert.equal(before.status, 'pending');
  // Due in an hour: must not run now.
  await s.runDue({ directOnly: true });
  assert.equal(s.tasks.find(t => t.id === task.id).status, 'pending');

  const got = await s.trigger(task.id);
  assert.equal(got.ok, true);
  const after = s.tasks.find(t => t.id === task.id);
  assert.notEqual(after.status, 'pending', '触发后不该还是待执行');
});

test('触发不改 dueAt', async () => {
  const s = await scheduler();
  const task = await reminder(s);
  const originalDue = s.tasks.find(t => t.id === task.id).dueAt;
  await s.trigger(task.id);
  // A manual trigger must not disturb the repeat schedule.
  assert.equal(s.tasks.find(t => t.id === task.id).dueAt ?? originalDue, originalDue);
});

test('不存在的 id 老实说找不到', async () => {
  const s = await scheduler();
  const got = await s.trigger('definitely-not-a-task');
  assert.equal(got.ok, false);
  assert.equal(got.error, 'NOT_FOUND');
});

test('已完成的任务不会再跑一遍', async () => {
  const s = await scheduler();
  const task = await reminder(s);
  await s.trigger(task.id);
  const got = await s.trigger(task.id);
  assert.equal(got.ok, false);
  assert.ok(['NOT_TRIGGERABLE', 'ALREADY_RUNNING'].includes(got.error), got.error);
});

test('同一个任务并发触发只有一次真的跑', async () => {
  const s = await scheduler();
  const task = await reminder(s);
  const results = await Promise.all([s.trigger(task.id), s.trigger(task.id)]);
  const ok = results.filter(r => r.ok).length;
  assert.ok(ok <= 1, `并发触发应该最多成功一次，实际 ${ok} 次`);
});
