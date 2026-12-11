import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UiPrefs } from '../store/ui-prefs.mjs';

const fresh = async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-uiprefs-'));
  return { root, prefs: await new UiPrefs(root).init() };
};

test('默认是关', async () => {
  const { prefs } = await fresh();
  assert.equal(prefs.get().showReasoning, false);
});

test('改完能读回来', async () => {
  const { root, prefs } = await fresh();
  await prefs.set({ showReasoning: true });
  const reopened = await new UiPrefs(root).init();
  assert.equal(reopened.get().showReasoning, true);
});

test('陌生键不写进文件', async () => {
  const { root, prefs } = await fresh();
  await prefs.set({ showReasoning: true, mystery: true });
  const raw = JSON.parse(await readFile(join(root, 'ui-prefs.json'), 'utf8'));
  assert.equal('mystery' in raw, false);
});

test('非布尔值被忽略，不把 true 覆盖成字符串', async () => {
  const { prefs } = await fresh();
  await prefs.set({ showReasoning: true });
  await prefs.set({ showReasoning: 'yes' });
  assert.equal(prefs.get().showReasoning, true);
});

test('文件里没有的键拿到默认值，不会被整体丢掉', async () => {
  const { root } = await fresh();
  await new UiPrefs(root).set({ showReasoning: true });
  const reopened = await new UiPrefs(root).init();
  assert.deepEqual(Object.keys(reopened.get()), ['showReasoning']);
});
