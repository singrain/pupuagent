import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Companion } from '../agent/companion.mjs';

// A minimal store: the wizard only touches config, memories and saveConfig.
function makeStore(config = null) {
  return {
    config, memories: [], recoveries: [], saved: null,
    async saveConfig(next) { this.saved = next; this.config = next; },
    async forget() {}, async updateMemory() {},
  };
}

function makeEngine(models = ['deepseek-chat', 'gpt-x']) {
  const engine = {
    modelNames: () => models, probes: 0, lastKey: null, lastConfig: null,
    runtimeInfo: () => ({ harness: 'PI SDK', version: '1.2.0', model: null, provider: null,
      authorizedFolders: [], scheduler: false }),
    async run(config, key) { engine.probes++; engine.lastKey = key; engine.lastConfig = config; return 'OK'; },
  };
  return engine;
}

test('the setup wizard walks service, address and model, and refuses a credential-bearing endpoint', async () => {
  const store = makeStore();
  const companion = new Companion(store, makeEngine());
  assert.match((await companion.send('设置模型')).text, /哪家服务/);
  assert.equal(companion.stage, 'provider');
  assert.match((await companion.send('自定义服务')).text, /API 地址/);
  assert.equal(companion.stage, 'url');
  // Credentials, query strings and fragments are all refused.
  assert.match((await companion.send('https://user:pass@example.com/v1')).text, /不含密钥/);
  assert.match((await companion.send('https://example.com/v1?x=1')).text, /不含密钥/);
  assert.equal(companion.stage, 'url');
  assert.match((await companion.send('https://example.com/v1')).text, /哪种接口/);
  assert.equal(companion.pending.baseUrl, 'https://example.com/v1');
  assert.match((await companion.send('OpenAI')).text, /模型名称/);
  assert.equal(companion.stage, 'model');
  assert.match((await companion.send('my-model')).text, /密钥/);
  assert.equal(companion.stage, 'key');
});

test('a loopback address is accepted for a custom service; a named service drops the old endpoint', async () => {
  const companion = new Companion(makeStore(), makeEngine());
  await companion.send('设置模型');
  await companion.send('自定义服务');
  assert.match((await companion.send('http://localhost:8080/v1')).text, /哪种接口/);
  assert.equal(companion.pending.baseUrl, 'http://localhost:8080/v1');
  // Ask when the address doesn't say the protocol; model name only after.
  assert.match((await companion.send('默认')).text, /模型名称/);
  // Switching to a named service must not keep a previously entered custom endpoint.
  await companion.send('设置模型');
  await companion.send('DeepSeek');
  assert.equal(companion.pending.provider, 'deepseek');
  assert.equal(companion.pending.baseUrl, undefined);
});

test('a model name outside the service list is refused for a named service', async () => {
  const companion = new Companion(makeStore(), makeEngine());
  await companion.send('设置模型');
  await companion.send('OpenAI');
  assert.match((await companion.send('not-a-real-model')).text, /不在该服务的模型列表/);
  assert.equal(companion.stage, 'model');
  assert.match((await companion.send('gpt-x')).text, /密钥/);
});

test('the key stage never forwards anything that is not a bare key', async () => {
  const store = makeStore();
  const engine = makeEngine();
  const companion = new Companion(store, engine);
  await companion.send('设置模型');
  await companion.send('DeepSeek');
  await companion.send('deepseek-chat');
  assert.equal(companion.stage, 'key');
  assert.match((await companion.send('has a space')).text, /只粘贴密钥本身/);
  assert.equal(engine.probes, 0, 'a rejected key must not trigger a connection probe');
  assert.match((await companion.send('sk-abcdefghijklmnop')).text, /连接成功/);
  assert.equal(engine.probes, 1);
  assert.equal(engine.lastKey, 'sk-abcdefghijklmnop');
  assert.equal(store.saved.provider, 'deepseek');
  assert.equal(companion.stage, null);
});

test('cancelling setup returns to chat, and a pasted key is intercepted outside the wizard', async () => {
  const companion = new Companion(makeStore(), makeEngine());
  await companion.send('设置模型');
  assert.match((await companion.send('取消设置')).text, /先不改/);
  assert.equal(companion.stage, null);
  const configured = new Companion(makeStore({ provider: 'deepseek', model: 'deepseek-chat' }), makeEngine());
  await configured.init('existing-key');
  const reply = await configured.send('sk-abcdefghijklmnopqrst');
  assert.match(reply.text, /这看起来是密钥/);
  assert.equal(reply.hideMessage, true, 'a pasted key must not be written into chat history');
});
