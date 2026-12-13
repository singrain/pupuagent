import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PiEngine } from '../agent/pi-engine.mjs';

// 分身可以选别的服务上的模型，那时候必须用那个服务自己的钥匙。
// 只带主对话这把的话，请求不会报错——它会安静地打到别人家，结果全错。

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
