import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler } from '../scheduler/scheduler.mjs';

test('task page is an immutable whitelist projection with stable groups, pagination and explicit truncation', () => {
  const scheduler = new Scheduler('/unused-fixture', { now: () => 1700000000000 });
  scheduler.save = scheduler.prune = scheduler.runDue = () => { throw Error('query must never mutate'); };
  scheduler.tasks = [
    { id: 'z', status: 'completed', result: 'x'.repeat(2010), checkpoint: { secret: true }, deliveryRoute: { secret: true } },
    { id: 'c', status: 'pending', dueAt: 'bad', title: 'unknown time' },
    { id: 'b', status: 'pending', dueAt: '2099-01-01T00:00:00Z', attempts: 2 },
    { id: 'a', status: 'pending', dueAt: '2099-01-01T00:00:00Z' },
    { id: 'run', status: 'running', dueAt: '2099-02-01T00:00:00Z' },
    { id: 'future', status: 'new-state', delivery: { requestId: 'private-receipt', status: 'queued' }, internalPath: '/secret' },
  ];
  const before = JSON.stringify(scheduler.tasks);
  const page = scheduler.listTasks({ limit: 3 });
  assert.deepEqual(page.tasks.map(t => t.id), ['run', 'a', 'b']);
  assert.equal(page.total, 6); assert.equal(page.nextOffset, 3); assert.equal(page.scope, 'current');
  assert.equal(page.now, '2023-11-14T22:13:20.000Z');
  assert.equal(page.tasks[1].attempts, undefined);
  const next = scheduler.listTasks({ offset: 3, limit: 3 });
  assert.deepEqual(next.tasks.map(t => t.id), ['c', 'future', 'z']);
  assert.equal(next.nextOffset, null); assert.equal(next.tasks[2].result.length, 2000); assert.equal(next.tasks[2].resultTruncated, true);
  assert.equal(next.tasks[1].status, 'new-state'); assert.equal(next.tasks[1].deliveryStatus, 'queued');
  assert.doesNotMatch(JSON.stringify(next), /checkpoint|secret|deliveryRoute|internalPath/);
  page.tasks[0].status = 'edited by caller';
  assert.equal(JSON.stringify(scheduler.tasks), before);
  assert.deepEqual(scheduler.listTasks({ offset: 999 }).tasks, []);
  for (const args of [{ offset: -1 }, { offset: 0.5 }, { limit: 0 }, { limit: 101 }, { limit: '10' }, { offset: null }]) {
    assert.throws(() => scheduler.listTasks(args), /INVALID_TASK_PAGE/);
  }
});
