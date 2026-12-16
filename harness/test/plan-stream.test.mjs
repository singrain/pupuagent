import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTaskContinuation } from '../agent/task-continuation.mjs';

/// Plans used to arrive only at turn end;
/// now every change is pushed so the UI follows.
test('清单每变一次就往外报一次', async () => {
  const seen = [];
  const c = createTaskContinuation({ onPlan: plan => seen.push(JSON.parse(JSON.stringify(plan))) });

  await c.planTool.execute('p1', {
    plan: [{ step: '读代码', status: 'in_progress' }, { step: '改代码', status: 'pending' }],
  });
  assert.equal(seen.length, 1, '第一次更新就该报出去');
  assert.equal(seen[0].items.length, 2);

  await c.planTool.execute('p2', {
    plan: [{ step: '读代码', status: 'completed' }, { step: '改代码', status: 'in_progress' }],
  });
  assert.equal(seen.length, 2, '每勾一条都要报，不是攒到最后');
  assert.equal(seen[1].items[0].status, 'completed');
  assert.equal(seen[1].items[1].status, 'in_progress');
});

test('界面回调出错不能把任务本身带崩', async () => {
  const c = createTaskContinuation({ onPlan: () => { throw new Error('界面炸了'); } });
  const result = await c.planTool.execute('p', { plan: [{ step: '读代码', status: 'pending' }] });
  assert.equal(JSON.parse(result.content[0].text).ok, true, '清单还是记下了');
});

test('清单不合法时不报出去', async () => {
  const seen = [];
  const c = createTaskContinuation({ onPlan: plan => seen.push(plan) });
  await c.planTool.execute('p', { plan: [] });
  assert.equal(seen.length, 0, '没接受的东西不该让界面去画');
});
