import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../store.mjs';
import { Companion } from '../agent/companion.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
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
  assert.match(initial.text, /1000000/);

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

test('an explicitly requested output budget is saved rather than treated as an implicit shrink', async t => {
  const { companion, root } = await companionWith(base, t);
  await companion.send('设置容量 200000 8192');

  const raised = await companion.send('设置容量 200000 16384');
  assert.match(raised.text, /每轮输出上限 16384/);
  assert.equal(JSON.parse(await readFile(join(root, 'model.json'), 'utf8')).maxTokens, 16384);

  // Lowering it explicitly is the user's call too.
  await companion.send('设置容量 200000 4096');
  assert.equal(JSON.parse(await readFile(join(root, 'model.json'), 'utf8')).maxTokens, 4096);

  // Changing both at once is fine as long as both values are valid.
  const both = await companion.send('设置容量 400000 20000');
  assert.match(both.text, /上下文 400000/);
  const saved = JSON.parse(await readFile(join(root, 'model.json'), 'utf8'));
  assert.equal(saved.contextWindow, 400000);
  assert.equal(saved.maxTokens, 20000);
});

test('an unreasonable capacity is refused atomically and can never delete a working declaration', async t => {
  const { companion, root } = await companionWith(base, t);
  await companion.send('设置容量 200000 8192');

  const tooSmall = await companion.send('设置容量 1000');
  assert.match(tooSmall.text, /这次没有改动/);
  assert.match(tooSmall.text, /上下文 1000/);
  assert.match(tooSmall.text, /当前仍是：上下文 200000/);
  const kept = JSON.parse(await readFile(join(root, 'model.json'), 'utf8'));
  assert.equal(kept.contextWindow, 200000, 'a working declaration survives an invalid entry');
  assert.equal(kept.maxTokens, 8192);

  const mismatched = await companion.send('设置容量 2000 99999');
  assert.match(mismatched.text, /每轮输出 99999/);
  const stillKept = JSON.parse(await readFile(join(root, 'model.json'), 'utf8'));
  assert.equal(stillKept.contextWindow, 200000);
  assert.equal(stillKept.maxTokens, 8192);

  // Shrinking the context must not silently reduce the existing output budget.
  const shrinking = await companion.send('设置容量 2000');
  assert.match(shrinking.text, /这次没有改动/);
  assert.match(shrinking.text, /每轮输出/);
  assert.equal(JSON.parse(await readFile(join(root, 'model.json'), 'utf8')).contextWindow, 200000);
});

test('declared capacity reaches the model the engine runs, not just the prompt', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-capacity-engine-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // The real engine, not a stub: the previous round's stub always answered with
  // customModelLimits and so never exercised the named-provider path.
  const store = new AppStore(join(root, 'app')); await store.init();
  const engine = new PiEngine(store); await engine.init();
  const model = engine.modelNames('openai')[0];
  await store.saveConfig({ provider: 'openai', model });
  const catalog = await engine.model(store.config, 'fake-key');
  assert.equal(engine.runtimeInfo(store.config).contextSource, 'PI model catalog');

  await store.saveConfig({ provider: 'openai', model, contextWindow: 200000, maxTokens: 8192 });
  const effective = await engine.model(store.config, 'fake-key');
  assert.equal(effective.contextWindow, 200000, 'the declaration has to reach the running model');
  assert.equal(effective.maxTokens, 8192);
  assert.equal(engine.runtimeInfo(store.config).contextWindow, 200000, 'the prompt must agree with the session');
  assert.match(engine.runtimeInfo(store.config).contextSource, /user-declared/);

  // Clearing the declaration returns to the catalog value instead of sticking.
  await store.saveConfig({ provider: 'openai', model });
  assert.equal((await engine.model(store.config, 'fake-key')).contextWindow, catalog.contextWindow);
});
