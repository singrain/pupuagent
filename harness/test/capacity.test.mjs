import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../store.mjs';
import { Companion } from '../companion.mjs';
import { customModelLimits } from '../model-limits.mjs';

const base = { provider: 'pupu-custom', model: 'custom-model', baseUrl: 'https://example.com/v1', api: 'openai-completions' };

// The real store is used on purpose: it validates declared capacity, so the
// "what was actually accepted" reporting is exercised rather than assumed.
async function companionWith(config, t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-capacity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AppStore(root); await store.init();
  await store.saveConfig(config);
  const engine = {
    modelNames: () => ['custom-model'],
    runtimeInfo: current => {
      const limits = customModelLimits(current);
      return { contextWindow: limits.contextWindow, contextSource: limits.source };
    },
  };
  const companion = new Companion(store, engine);
  await companion.init('test-key');
  return { store, companion, root };
}

test('capacity can be viewed, declared and cleared from chat', async t => {
  const { companion, root } = await companionWith(base, t);

  const initial = await companion.send('查看容量');
  assert.match(initial.text, /保守回退/, 'nothing declared yet falls back conservatively');
  assert.match(initial.text, /32000/);

  const set = await companion.send('设置容量 200000 8192');
  assert.match(set.text, /上下文 200000/);
  assert.match(set.text, /每轮输出上限 8192/);
  const saved = JSON.parse(await readFile(join(root, 'model.json'), 'utf8'));
  assert.equal(saved.contextWindow, 200000);
  assert.equal(saved.maxTokens, 8192);

  const viewed = await companion.send('容量');
  assert.match(viewed.text, /contextWindow=200000/);

  const cleared = await companion.send('清除容量');
  assert.match(cleared.text, /已清除/);
  const after = JSON.parse(await readFile(join(root, 'model.json'), 'utf8'));
  assert.equal(after.contextWindow, undefined);
  assert.equal(after.maxTokens, undefined);
  assert.equal(after.provider, 'pupu-custom', 'clearing capacity must not disturb the connection settings');
});

test('an unreasonable capacity is refused with the reason instead of silently accepted', async t => {
  const { companion, root } = await companionWith(base, t);

  const tooSmall = await companion.send('设置容量 1000');
  assert.match(tooSmall.text, /忽略了不合理的值/);
  assert.match(tooSmall.text, /上下文 1000/);
  assert.match(tooSmall.text, /未声明/, 'the refused value is not reported as in effect');
  const saved = JSON.parse(await readFile(join(root, 'model.json'), 'utf8'));
  assert.equal(saved.contextWindow, undefined);

  // Output larger than the context window is dropped, while the context sticks.
  const mismatched = await companion.send('设置容量 2000 99999');
  assert.match(mismatched.text, /每轮输出 99999/);
  assert.match(mismatched.text, /上下文 2000/);
  const kept = JSON.parse(await readFile(join(root, 'model.json'), 'utf8'));
  assert.equal(kept.contextWindow, 2000);
  assert.equal(kept.maxTokens, undefined);
});
