import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { Companion } from '../agent/companion.mjs';
import { FileAccess } from '../store/files.mjs';
async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-reliability-'));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}
test('JSON keeps one good backup and recovers only when opted in; corrupt original retained', async t => {
  const root = await area(t), path = join(root, 'memory.json');
  await writeJson(path, ['previous']); await writeJson(path, ['latest']);
  await writeFile(path, '{broken');
  await assert.rejects(readJson(path, []), /JSON_DAMAGED/);
  assert.equal(await readFile(path, 'utf8'), '{broken');
  await assert.rejects(writeJson(path, []));
  assert.deepEqual(await readJson(path, [], { recover: true }), ['previous']);
  const retained = (await readdir(root)).find(name => name.includes('.corrupt-'));
  assert.equal(await readFile(join(root, retained), 'utf8'), '{broken');
  await writeFile(join(root, 'no-backup.json'), '{broken');
  await assert.rejects(readJson(join(root, 'no-backup.json'), [], { recover: true }), /没有可用备份/);
});
test('scheduler validation identifies actual issue and exposes a fresh clock', async t => {
  const root = await area(t); let now = Date.parse('2026-10-15T04:00:00Z');
  const scheduler = new Scheduler(root, { now: () => now }); await scheduler.init();
  const valid = { kind: 'reminder', title: 'test', text: 'test', dueAt: new Date(now + 60000).toISOString() };
  for (const [change, message] of [
    [{ kind: 'bad' }, /类型/], [{ title: '' }, /标题不能为空/], [{ text: '' }, /内容不能为空/],
    [{ title: 'x'.repeat(101) }, /标题不能超过/], [{ text: 'x'.repeat(4001) }, /内容不能超过/],
    [{ dueAt: '2026-10-15T12:00:00' }, /时区/], [{ dueAt: 'invalidZ' }, /无法解析/],
    [{ dueAt: new Date(now - 5000).toISOString() }, /已过去/], [{ repeatMinutes: 0 }, /重复间隔/],
  ]) await assert.rejects(scheduler.create({ ...valid, ...change }), message);
  const clock = scheduler.tools().find(tool => tool.name === 'current_time');
  now += 10000;
  assert.equal(JSON.parse((await clock.execute()).content[0].text).now, new Date(now).toISOString());
});
test('colloquial reminders including 1min create locally without asking the model for dates', async t => {
  const root = await area(t), scheduler = new Scheduler(root); await scheduler.init();
  const companion = new Companion({ config: null }, { scheduler });
  for (const text of ['1min后跟我打个招呼', '2分钟后提醒我喝水', '1小时后叫我休息', 'remind me in 3 minutes to stretch']) {
    const before = Date.now(); const reply = await companion.send(text);
    assert.match(reply.text, /安排好/);
    const task = scheduler.tasks.at(-1);
    const expected = text.startsWith('2') ? 120000 : text.startsWith('1小时') ? 3600000 : text.startsWith('remind') ? 180000 : 60000;
    assert.ok(Math.abs(Date.parse(task.dueAt) - before - expected) < 2000);
  }
});
test('default search covers all roots without duplicating nested-root matches', async t => {
  const root = await area(t), app = join(root, 'app'), first = join(root, 'one'), second = join(root, 'two');
  for (const dir of [app, first, second, join(first, 'nested')]) await mkdir(dir);
  await writeFile(join(second, 'target.txt'), 'test'); await writeFile(join(first, 'nested', 'target.txt'), 'test');
  const access = new FileAccess(app); await access.setRoots([first, second, join(first, 'nested')]);
  const tool = access.tools().find(tool => tool.name === 'file_search');
  const found = JSON.parse((await tool.execute('test', { query: 'target' })).content[0].text);
  assert.deepEqual(found.matches.sort(), [join(first, 'nested', 'target.txt'), join(second, 'target.txt')].sort());
  const scoped = JSON.parse((await tool.execute('test', { query: 'target', path: second })).content[0].text);
  assert.deepEqual(scoped.matches, [join(second, 'target.txt')]);
});

test('store recovery is visible to the user once and never silently resets memories', async t => {
  const { AppStore } = await import('../store.mjs');
  const root = await area(t), path = join(root, 'memory.json');
  await writeJson(path, [{ text: 'previous preference' }]);
  await writeJson(path, [{ text: 'new preference' }]);
  await writeFile(path, '{broken');
  const store = new AppStore(root); await store.init();
  assert.equal(store.memories[0].text, 'previous preference');
  const companion = new Companion(store, {});
  assert.match((await companion.init()).text, /已从上一份有效备份恢复/);
  assert.doesNotMatch(companion.view('next').text, /已从上一份有效备份恢复/);
});
