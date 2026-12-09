import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Companion } from '../agent/companion.mjs';

// 设置流程里"有哪些模型"这一步：手上有密钥就该问服务端，没有就退回内置清单。
// 这里只关心它在两种情况下各走了哪条路，不关心真实网络。

const store = () => ({
  config: null,
  memories: [],
  saveConfig: async () => {},
  forget: async () => { throw new Error('unused'); },
  updateMemory: async () => { throw new Error('unused'); },
});

function engineWith({ remote, builtin = ['b-model', 'a-model'] }) {
  const calls = [];
  return {
    calls,
    modelNames: () => builtin,
    remoteModelNames: async (config, key) => { calls.push({ config, key }); return remote; },
    run: async () => ({ text: 'ok' }),
    capabilityInfo: async () => ({ harness: 'x', version: '1' }),
  };
}

async function reachModelStage(companion) {
  // 直接推进到「等你发模型名」这一步，绕开前面的服务商/地址问答。
  companion.stage = 'model';
  companion.pending = { provider: 'pupu-custom', baseUrl: 'https://relay.example/v1', api: 'openai-completions' };
}

test('with a key it asks the service for the real list', async () => {
  const engine = engineWith({ remote: ['relay-only-model'] });
  const companion = new Companion(store(), engine);
  await reachModelStage(companion);
  companion.key = 'sk-test';

  const view = await companion.send('有哪些模型');
  assert.equal(engine.calls.length, 1, 'should have asked the service');
  assert.match(view.text, /relay-only-model/);
  assert.match(view.text, /服务端返回了 1 个模型/);
});

test('without a key it never calls the service and uses the builtin list', async () => {
  const engine = engineWith({ remote: ['should-not-appear'] });
  const companion = new Companion(store(), engine);
  await reachModelStage(companion);
  companion.key = '';

  const view = await companion.send('有哪些模型');
  assert.equal(engine.calls.length, 0, 'must not ask the service without a key');
  assert.match(view.text, /a-model/);
});

test('a failing service list falls back to the builtin list instead of blocking setup', async () => {
  const engine = engineWith({ remote: [] });
  engine.remoteModelNames = async () => { throw new Error('MODEL_LIST_HTTP_500'); };
  const companion = new Companion(store(), engine);
  await reachModelStage(companion);
  companion.key = 'sk-test';

  const view = await companion.send('有哪些模型');
  assert.match(view.text, /a-model/, 'setup must keep going with the builtin list');
});
