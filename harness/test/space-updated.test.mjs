import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Spaces } from '../store/spaces.mjs';

/// The content-changed dot: directory fingerprint, not a task ran.
///
/// Guards: unchanged no dot, changed dot, seen clears, never opened no dot.

async function makeSpace(t, { files = { 'index.html': '<h1>hi</h1>' } } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'pupu-space-badge-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), content);
  }
  return dir;
}

test('没打开过的空间不算「有更新」', async t => {
  const dir = await makeSpace(t);
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  await spaces.add({ path: dir, title: '看板' });
  const [item] = await spaces.list();
  // Dots on import imply missed content before anything was seen.
  assert.equal(item.updated, false);
});

test('打开一次之后，内容没动就不亮', async t => {
  const dir = await makeSpace(t);
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const added = await spaces.add({ path: dir, title: '看板' });
  await spaces.touch(added.item.id);
  const [item] = await spaces.list();
  assert.equal(item.updated, false);
});

test('打开过之后内容变了，就亮', async t => {
  const dir = await makeSpace(t);
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const added = await spaces.add({ path: dir, title: '看板' });
  await spaces.touch(added.item.id);
  // Change the file and bump mtime so the same millisecond differs.
  await writeFile(join(dir, 'index.html'), '<h1>换了一批数据</h1>');
  const later = new Date(Date.now() + 5000);
  await utimes(join(dir, 'index.html'), later, later);
  const [item] = await spaces.list();
  assert.equal(item.updated, true);
});

test('新加一个文件也算内容变了', async t => {
  const dir = await makeSpace(t);
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const added = await spaces.add({ path: dir, title: '看板' });
  await spaces.touch(added.item.id);
  await writeFile(join(dir, 'data.json'), '{"n":1}');
  const [item] = await spaces.list();
  assert.equal(item.updated, true);
});

test('看过之后红点灭掉', async t => {
  const dir = await makeSpace(t);
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const added = await spaces.add({ path: dir, title: '看板' });
  await spaces.touch(added.item.id);
  await writeFile(join(dir, 'data.json'), '{"n":1}');
  assert.equal((await spaces.list())[0].updated, true);
  // User opened it: fingerprint recorded, dot clears.
  await spaces.touch(added.item.id);
  assert.equal((await spaces.list())[0].updated, false);
});

test('隐藏文件不算——编辑器存盘的临时文件不该触发红点', async t => {
  const dir = await makeSpace(t);
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const added = await spaces.add({ path: dir, title: '看板' });
  await spaces.touch(added.item.id);
  await writeFile(join(dir, '.index.html.swp'), '临时');
  const [item] = await spaces.list();
  assert.equal(item.updated, false);
});

test('子目录里的变化也算', async t => {
  const dir = await makeSpace(t);
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const added = await spaces.add({ path: dir, title: '看板' });
  await spaces.touch(added.item.id);
  await mkdir(join(dir, 'assets'));
  await writeFile(join(dir, 'assets', 'chart.svg'), '<svg/>');
  const [item] = await spaces.list();
  assert.equal(item.updated, true);
});

test('指纹是稳定的：同一个目录连算两次结果一样', async t => {
  const dir = await makeSpace(t, {
    files: { 'index.html': '<h1>a</h1>', 'b.js': 'console.log(1)' },
  });
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const first = await spaces.fingerprint(dir);
  const second = await spaces.fingerprint(dir);
  assert.equal(first, second);
  assert.ok(first.length > 0);
});

test('换图标：写进去了，下次 list 能读回来', async t => {
  const dir = await makeSpace(t);
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const added = await spaces.add({ path: dir, title: '看板' });
  assert.equal(added.item.icon, '');

  const ok = await spaces.setIcon(added.item.id, 'chart');
  assert.equal(ok.ok, true);
  assert.equal((await spaces.list())[0].icon, 'chart');
});

test('换图标：拿空串就是恢复默认', async t => {
  const dir = await makeSpace(t);
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const added = await spaces.add({ path: dir, title: '看板' });
  await spaces.setIcon(added.item.id, 'brush');
  await spaces.setIcon(added.item.id, '');
  assert.equal((await spaces.list())[0].icon, '');
});

test('换图标：给一个不存在的空间不会崩，如实报找不到', async t => {
  const spaces = new Spaces(await mkdtemp(join(tmpdir(), 'pupu-space-store-')));
  await spaces.init();
  const result = await spaces.setIcon('00000000-0000-0000-0000-000000000000', 'chart');
  assert.equal(result.ok, false);
  assert.equal(result.error, 'NOT_FOUND');
});
