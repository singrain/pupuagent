import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Spaces } from '../store/spaces.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';

async function harness() {
  const root = await mkdtemp(join(tmpdir(), 'pupu-spacetools-'));
  const spaces = new Spaces(root);
  await spaces.init();
  const engine = new PiEngine({});
  engine.spaces = spaces;
  return { root, spaces, engine };
}

async function makeSpace(root, name) {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'index.html'), `<html><head><title>${name} 看板</title></head></html>`);
  return dir;
}

function text(result) {
  return JSON.parse(result.content[0].text);
}

test('三个工具都暴露出来', async () => {
  const { engine } = await harness();
  const names = engine.spaceTools().map(tool => tool.name);
  assert.deepEqual(names, ['spaces_list', 'spaces_import', 'spaces_remove']);
});

test('没有 spaces 就不暴露工具', async () => {
  const engine = new PiEngine({});
  assert.deepEqual(engine.spaceTools(), []);
});

test('导入后列表里能看到', async () => {
  const { root, engine } = await harness();
  const dir = await makeSpace(root, 'dash');
  const imported = text(await engine.spaceTools()[1].execute('1', { path: dir }));
  assert.equal(imported.ok, true);
  assert.equal(imported.item.title, 'dash 看板');
  const listed = text(await engine.spaceTools()[0].execute('1', {}));
  assert.equal(listed.items.length, 1);
});

test('没有 index.html 的目录导入会回来 NO_ENTRY', async () => {
  const { root, engine } = await harness();
  const dir = join(root, 'empty');
  await mkdir(dir, { recursive: true });
  const got = text(await engine.spaceTools()[1].execute('1', { path: dir }));
  assert.equal(got.ok, false);
  assert.equal(got.error, 'NO_ENTRY');
});

test('移除只从列表消失，目录还在', async () => {
  const { root, spaces, engine } = await harness();
  const dir = await makeSpace(root, 'dash');
  const imported = text(await engine.spaceTools()[1].execute('1', { path: dir }));
  const removed = text(await engine.spaceTools()[2].execute('1', { id: imported.item.id }));
  assert.equal(removed.ok, true);
  assert.deepEqual((await spaces.list()), []);
  assert.equal((await spaces.validate(dir)).ok, true);
});

test('空路径直接报错，不会去访问根目录', async () => {
  const { engine } = await harness();
  await assert.rejects(() => engine.spaceTools()[1].execute('1', { path: '   ' }), /SPACE_NO_PATH/);
});
