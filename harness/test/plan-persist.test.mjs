import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionHistory } from '../store/history.mjs';
import { planDigest } from '../agent/task-plan.mjs';

/// 清单属于会话，不属于进程。
///
/// 以前它只活在引擎内存里：重启就没了，另一个会话一开跑就被顶掉，看 A 时 B 在跑
/// A 那边也清成 null。用户看到的是「有时候有、有时候没有」。
///
/// 这里守的是：存了能读回来、读的是最后一条、老会话没有就是 null，
/// 以及最要紧的一条——它绝不能进模型上下文。

async function fresh(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-plan-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  return history;
}

const sample = () => [
  { step: '读代码', status: 'completed' },
  { step: '改实现', status: 'in_progress', note: '正在改' },
  { step: '跑测试', status: 'pending' },
];

test('存进去的清单能读回来', async t => {
  const history = await fresh(t);
  const { id } = await history.create();
  await history.appendPlan(id, sample());

  const page = await history.open(id, false);
  assert.ok(page.plan, '应该有清单');
  assert.equal(page.plan.items.length, 3);
  assert.equal(page.plan.items[0].step, '读代码');
  assert.equal(page.plan.items[1].note, '正在改');
});

test('清单不进消息流', async t => {
  const history = await fresh(t);
  const { id } = await history.create();
  await history.appendPlan(id, sample());

  const page = await history.open(id, false);
  // 它不是对话内容，不该冒充一条消息出现在气泡里。
  assert.equal(page.messages.length, 0);
});

test('读的是最后一条', async t => {
  const history = await fresh(t);
  const { id } = await history.create();

  await history.appendPlan(id, [{ step: '第一版', status: 'pending' }]);
  await history.appendPlan(id, [{ step: '第二版', status: 'in_progress' }]);
  await history.appendPlan(id, [{ step: '第三版', status: 'completed' }]);

  const page = await history.open(id, false);
  assert.equal(page.plan.items.length, 1);
  assert.equal(page.plan.items[0].step, '第三版');
});

test('老会话没有清单就是 null，不伪造', async t => {
  const history = await fresh(t);
  const { id } = await history.create();
  const page = await history.open(id, false);
  assert.equal(page.plan, null);
});

test('带窗口读也带着清单', async t => {
  const history = await fresh(t);
  const { id } = await history.create();
  await history.appendPlan(id, sample());
  const page = await history.open(id, false, { limit: 10, offset: 0 });
  assert.ok(page.plan, '分页读不该把清单弄丢');
  assert.equal(page.plan.items.length, 3);
});

test('清单里不认识的字段被丢掉，只留三样', async t => {
  const history = await fresh(t);
  const { id } = await history.create();
  await history.appendPlan(id, [
    { step: '一步', status: 'pending', note: '注', evil: '不该存下来' },
  ]);
  const page = await history.open(id, false);
  assert.deepEqual(Object.keys(page.plan.items[0]).sort(), ['note', 'status', 'step']);
});

test('空清单不炸', async t => {
  const history = await fresh(t);
  const { id } = await history.create();
  await history.appendPlan(id, []);
  const page = await history.open(id, false);
  // 空数组是合法的：它说明「这一轮确实没列清单」，读回来不该是半个对象。
  assert.equal(page.plan, null);
});

test('digest 相同说明是同一份清单', () => {
  const a = planDigest({ items: sample() });
  const b = planDigest({ items: sample() });
  assert.equal(a, b);
});

test('改一个状态 digest 就变——这是「变了才写」的依据', () => {
  const before = planDigest({ items: sample() });
  const after = planDigest({
    items: sample().map((item, index) =>
      index === 1 ? { ...item, status: 'completed' } : item),
  });
  assert.notEqual(before, after);
});
