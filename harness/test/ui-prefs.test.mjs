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
  assert.deepEqual(Object.keys(reopened.get()), ['showReasoning', 'themeMode', 'notifications', 'locale', 'helperProfileId', 'liveProfileId', 'liveModelConfig', 'liveModelAccount']);
});

test('外观默认跟随系统', async () => {
  const { prefs } = await fresh();
  assert.equal(prefs.get().themeMode, 'system');
});

test('外观改完能读回来', async () => {
  const { root, prefs } = await fresh();
  await prefs.set({ themeMode: 'dark' });
  const reopened = await new UiPrefs(root).init();
  assert.equal(reopened.get().themeMode, 'dark');
});

test('不认识的外观值不存', async () => {
  // Stored, it becomes an unknown value: the UI falls back and the user thinks it saved.
  const { prefs } = await fresh();
  await prefs.set({ themeMode: 'dark' });
  await prefs.set({ themeMode: 'purple' });
  assert.equal(prefs.get().themeMode, 'dark');
});

test('文件里的脏外观值不会把界面锁死', async () => {
  const { root } = await fresh();
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(root, 'ui-prefs.json'), JSON.stringify({ themeMode: 'nostalgia' }));
  const reopened = await new UiPrefs(root).init();
  assert.equal(reopened.get().themeMode, 'system');
});

test('外观是布尔值时也不接受', async () => {
  const { prefs } = await fresh();
  await prefs.set({ themeMode: 'light' });
  await prefs.set({ themeMode: true });
  assert.equal(prefs.get().themeMode, 'light');
});

test('语言默认跟随系统', async () => {
  const { prefs } = await fresh();
  assert.equal(prefs.get().locale, 'system');
});

test('语言改完能读回来', async () => {
  const { root, prefs } = await fresh();
  await prefs.set({ locale: 'ja' });
  const reopened = await new UiPrefs(root).init();
  assert.equal(reopened.get().locale, 'ja');
});

test('不认识的语言值不存，免得界面回退成默认却让人以为设过了', async () => {
  const { prefs } = await fresh();
  await prefs.set({ locale: 'klingon' });
  assert.equal(prefs.get().locale, 'system');
  await prefs.set({ locale: 'zh-Hans' });
  assert.equal(prefs.get().locale, 'zh-Hans');
});

test('通知默认开，关掉后能记住', async () => {
  const { root, prefs } = await fresh();
  assert.equal(prefs.get().notifications, true);
  await prefs.set({ notifications: false });
  const reopened = await new UiPrefs(root).init();
  assert.equal(reopened.get().notifications, false);
});

test('分身用哪个模型能存下来', async () => {
  // Used to be broken: the default empty string was neither bool nor enum,
  // acceptable returned false, so it never saved.
  const { root, prefs } = await fresh();
  await prefs.set({ helperProfileId: 'svc-abc:glm-5.3' });
  assert.equal(prefs.get().helperProfileId, 'svc-abc:glm-5.3');
  const reopened = await new UiPrefs(root).init();
  assert.equal(reopened.get().helperProfileId, 'svc-abc:glm-5.3', '重启后还在');
  await prefs.set({ helperProfileId: '' });
  assert.equal(prefs.get().helperProfileId, '', '清空也要能存');
});

test('dedicated Live model config is stored as non-secret json text and can be cleared', async () => {
  const { root, prefs } = await fresh();
  const config = JSON.stringify({ provider: 'openai', model: 'gpt-realtime-2.1', baseUrl: 'https://api.openai.com/v1' });
  await prefs.set({ liveModelConfig: config, liveModelAccount: 'svc-live', liveProfileId: '' });
  assert.equal(prefs.get().liveModelConfig, config);
  assert.equal(prefs.get().liveModelAccount, 'svc-live');
  const reopened = await new UiPrefs(root).init();
  assert.equal(reopened.get().liveModelConfig, config, '重启后还在');
  await prefs.set({ liveModelConfig: '', liveModelAccount: '' });
  assert.equal(prefs.get().liveModelConfig, '', '清空也要能存');
});
