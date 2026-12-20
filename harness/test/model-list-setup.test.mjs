import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Companion } from '../agent/companion.mjs';

// Setup's which models: with a key ask the server, without fall back to the built-in list.
// Only the two paths, no real network.

const store = () => ({
  config: { provider: 'pupu-custom', baseUrl: 'https://relay.example/v1/' },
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
  // Jump straight to waiting for the model name, skipping provider/address Q&A.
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

test('a different provider or endpoint never inherits the active credential', async () => {
  for (const config of [null, {provider:'openai'}, {provider:'pupu-custom', baseUrl:'https://other.example/v1'}]) {
    const engine = engineWith({ remote: ['unexpected'] });
    const companion = new Companion({ ...store(), config }, engine);
    await reachModelStage(companion);
    companion.key = 'sk-test';
    const view = await companion.send('有哪些模型');
    assert.equal(engine.calls.length, 0);
    assert.match(view.text, /a-model/);
  }
});
