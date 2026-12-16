import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PiEngine } from '../agent/pi-engine.mjs';

// Helper may pick a model on another service and must use that service's key;
// otherwise the request silently hits the wrong place.

const engineWith = (override) => ({
  helperModelOverride: () => override,
  model: async (config, key) => `${config.model}:${key}`,
});

const run = (override, mainKey = 'key-main') =>
  PiEngine.prototype.helperModel.call(engineWith(override), { model: 'deepseek' }, mainKey);

test('换到别的端点时用那个端点自己的钥匙', async () => {
  assert.equal(await run({ config: { model: 'glm-5.3' }, key: 'key-other' }), 'glm-5.3:key-other');
});

test('同一个端点沿用手上这把钥匙', async () => {
  assert.equal(await run({ config: { model: 'glm-5.3' }, key: null }), 'glm-5.3:key-main');
});

test('没设分身模型就用主对话的', async () => {
  assert.equal(await run(null), 'deepseek:key-main');
});

test('分身模型用不了就退回主对话，而不是整个跑不起来', async () => {
  const engine = {
    helperModelOverride: () => ({ config: { model: 'broken' }, key: 'k' }),
    model: async (config, key) => {
      if (config.model === 'broken') throw new Error('MODEL_UNAVAILABLE');
      return `${config.model}:${key}`;
    },
  };
  const result = await PiEngine.prototype.helperModel.call(engine, { model: 'deepseek' }, 'key-main');
  assert.equal(result, 'deepseek:key-main');
});


test('分身注册 provider 时用自己的名字，不会盖掉主对话那套', async () => {
  // registerProvider is global: a helper sharing pupu-custom overwrites the main chat's
  // endpoint and key — 401 next turn.
  const calls = [];
  const engine = {
    helperModelOverride: () => ({ config: { model: '默认', baseUrl: 'http://127.0.0.1:8399' }, key: 'k2' }),
    model: async (config, key, name) => {
      calls.push({ model: config.model, name: name || 'pupu-custom' });
      return config.model;
    },
  };
  await PiEngine.prototype.helperModel.call(engine, { model: 'deepseek' }, 'k1');
  assert.equal(calls[0].name, 'pupu-helper', '分身必须用独立的 provider 名');
});
