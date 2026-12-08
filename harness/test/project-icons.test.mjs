import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionHistory } from '../store/history.mjs';
import { writeJson } from '../store.mjs';
import { cleanProjectIcon, PROJECT_ICONS } from '../store/project-icons.mjs';

// 图标是索引里的一条记录，不是会话文件的一部分：换图标不该动历史，也不该丢历史。
async function projectWith(t, icon) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-project-icon-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), []);
  const history = new SessionHistory(root);
  // 清单里没有主会话时，第一条会被当成主会话——主会话不能是项目，先占一条位。
  await history.create();
  const { id } = await history.createDetached({ title: '打水漂小游戏' });
  await history.setProject(id, { brief: '打水漂小游戏', icon });
  const { items } = await history.inventory();
  return items.find(item => item.id === id);
}

test('a chosen icon is written to the index and handed back with the session', async t => {
  const item = await projectWith(t, 'gamepad');
  assert.equal(item.kind, 'project');
  assert.equal(item.project.icon, 'gamepad');
  assert.equal(item.project.brief, '打水漂小游戏');
});

test('changing only the folder keeps the icon that was already chosen', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-project-icon-keep-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), []);
  const history = new SessionHistory(root);
  // 清单里没有主会话时，第一条会被当成主会话——主会话不能是项目，先占一条位。
  await history.create();
  const { id } = await history.createDetached({ title: '打水漂小游戏' });
  await history.setProject(id, { brief: '打水漂小游戏', icon: 'gamepad' });
  // 老客户端、或者只是想改目录的那一次，根本不带 icon。
  await history.setProject(id, { brief: '打水漂小游戏', icon: null });
  const { items } = await history.inventory();
  assert.equal(items.find(item => item.id === id).project.icon, 'gamepad');
});

test('an icon this build cannot draw is not stored', async t => {
  const item = await projectWith(t, 'no-such-icon');
  assert.equal(item.project.icon, undefined);
  assert.equal(cleanProjectIcon('no-such-icon'), '');
  assert.equal(cleanProjectIcon(' code '), 'code');
  assert.ok(PROJECT_ICONS.includes('folder'), 'the default must be a real choice');
});
