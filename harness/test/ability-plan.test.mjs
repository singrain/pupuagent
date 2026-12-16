import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AbilityCenter } from '../channels/ability-center.mjs';

async function center() {
  const root = await mkdtemp(join(tmpdir(), 'pupu-plan-'));
  const c = new AbilityCenter(root);
  await c.init();
  return c;
}

const tools = () => [
  { name: 'update_plan', label: '任务清单', description: 'd', parameters: {} },
  { name: 'report_task_state', label: '状态', description: 'd', parameters: {} },
  { name: 'weather_query', label: '天气', description: 'd', parameters: {} },
];

test('清单能力默认开', async () => {
  const c = await center();
  const plan = c.list().items.find(item => item.id === 'plan');
  assert.ok(plan, '能力中心里应该有这一项');
  assert.equal(plan.enabled, true);
});

test('关掉清单后 update_plan 不再提供', async () => {
  const c = await center();
  await c.set({ id: 'plan', enabled: false, revision: c.state.revision, confirmImpact: true });
  const names = c.tools(tools()).map(t => t.name);
  assert.equal(names.includes('update_plan'), false);
});

test('关掉清单不影响 report_task_state', async () => {
  const c = await center();
  await c.set({ id: 'plan', enabled: false, revision: c.state.revision, confirmImpact: true });
  const names = c.tools(tools()).map(t => t.name);
  // Status reporting is not part of the plan ability: turning it off must not stop
  // reporting results.
  assert.equal(names.includes('report_task_state'), true);
});

test('关掉清单不影响别的能力', async () => {
  const c = await center();
  await c.set({ id: 'plan', enabled: false, revision: c.state.revision, confirmImpact: true });
  assert.equal(c.tools(tools()).map(t => t.name).includes('weather_query'), true);
});

test('重新打开后 update_plan 回来了', async () => {
  const c = await center();
  await c.set({ id: 'plan', enabled: false, revision: c.state.revision, confirmImpact: true });
  await c.set({ id: 'plan', enabled: true, revision: c.state.revision });
  assert.equal(c.tools(tools()).map(t => t.name).includes('update_plan'), true);
});

test('分身能力默认开，关掉后工具不再提供', async () => {
  const c = await center();
  const item = c.list().items.find(entry => entry.id === 'helper');
  assert.ok(item, '能力中心里应该有「分身」');
  assert.equal(item.enabled, true, '默认开：不想要的人自己去关');
  const tools = () => [{ name: 'spawn_helper', label: '分身', description: 'd', parameters: {} }];
  assert.equal(c.tools(tools()).map(tool => tool.name).includes('spawn_helper'), true);
  await c.set({ id: 'helper', enabled: false, revision: c.state.revision, confirmImpact: true });
  assert.equal(c.tools(tools()).map(tool => tool.name).includes('spawn_helper'), false);
  await c.set({ id: 'helper', enabled: true, revision: c.state.revision });
  assert.equal(c.tools(tools()).map(tool => tool.name).includes('spawn_helper'), true);
});
