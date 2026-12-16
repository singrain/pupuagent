import assert from 'node:assert/strict';
import test from 'node:test';
import { profileIdentity, profilesWithCurrent, refuseWhileWorking, rememberProfile, serviceAccount, createCandidate } from '../model-profiles.mjs';

const deepseek = { provider: 'pupu-custom', model: 'deepseek-v4.1-flash', baseUrl: 'https://opencode.ai/zen/go/v1', api: 'openai-completions' };
const official = { provider: 'deepseek', model: 'deepseek-flash' };

test('a key belongs to the service, so the trailing slash does not split it in two', () => {
  assert.equal(
    serviceAccount({ provider: 'pupu-custom', baseUrl: 'https://opencode.ai/zen/go/v1' }),
    serviceAccount({ provider: 'pupu-custom', baseUrl: 'https://opencode.ai/zen/go/v1/' }),
  );
});

test('表单提交的空白字段在探测之前就被拦下', () => {
  // A probe really sends a request. Incomplete fields must not send, nor blame the connection.
  assert.throws(() => createCandidate({ model: 'x', key: '   ' }), /MODEL_KEY_MISSING/);
  assert.throws(() => createCandidate({ model: '  ', key: 'sk-1' }), /MODEL_NAME_MISSING/);
});

test('表单不选服务商时归到自定义，而不是留一个空 provider', () => {
  const { config } = createCandidate({ model: 'm', key: 'sk-1' });
  assert.equal(config.provider, 'pupu-custom');
});

test('表单里的地址去尾斜杠，免得同一个服务存成两次', () => {
  const a = createCandidate({ provider: 'pupu-custom', model: 'm', key: 'k', baseUrl: 'https://x/v1/' });
  const b = createCandidate({ provider: 'pupu-custom', model: 'm', key: 'k', baseUrl: 'https://x/v1' });
  assert.equal(a.config.baseUrl, 'https://x/v1');
  assert.equal(profileIdentity(a.config), profileIdentity(b.config));
});

test('表单不把空地址和空接口风格存进去', () => {
  // An empty string stored makes the engine treat it as an explicitly empty address, not default.
  const { config } = createCandidate({ provider: 'deepseek', model: 'm', key: 'k' });
  assert.equal('baseUrl' in config, false);
  assert.equal('api' in config, false);
});

test('表单交上来的密钥会去掉首尾空白', () => {
  const { key } = createCandidate({ model: 'm', key: '  sk-abc  ' });
  assert.equal(key, 'sk-abc');
});

test('a key belongs to the service, so the trailing slash does not split it in two', () => {
  assert.equal(
    serviceAccount({ provider: 'pupu-custom', baseUrl: 'https://opencode.ai/zen/go/v1' }),
    serviceAccount({ provider: 'pupu-custom', baseUrl: 'https://opencode.ai/zen/go/v1/' }),
  );
});

test('two services that sell the same model keep separate keys', () => {
  const throughOpencode = serviceAccount(deepseek);
  const direct = serviceAccount(official);
  assert.notEqual(throughOpencode, direct);
  // Two models on one endpoint do share it: the key is not per model.
  assert.equal(throughOpencode, serviceAccount({ ...deepseek, model: 'deepseek-flash' }));
});

test('the account name says nothing about the secret or the path', () => {
  const account = serviceAccount(deepseek);
  assert.match(account, /^svc-[0-9a-f]{24}$/);
  assert.ok(!account.includes('opencode'));
  assert.ok(!account.includes('/'));
});

test('remembering a setup twice moves it to the front without inventing a duplicate', () => {
  let list = rememberProfile([], official, '2026-01-01T00:00:00.000Z');
  list = rememberProfile(list, deepseek, '2026-02-02T00:00:00.000Z');
  assert.equal(list.length, 2);
  assert.equal(list[0].model, 'deepseek-v4.1-flash');
  list = rememberProfile(list, official, '2026-03-03T00:00:00.000Z');
  assert.equal(list.length, 2);
  assert.equal(list[0].model, 'deepseek-flash');
  // Re-saving keeps the original timestamp: editing a budget is not having just switched.
  assert.equal(list[0].at, '2026-01-01T00:00:00.000Z');
});

test('the list is capped so a long history does not grow without end', () => {
  let list = [];
  for (let index = 0; index < 30; index += 1) {
    list = rememberProfile(list, { provider: 'openai', model: `model-${index}` });
  }
  assert.equal(list.length, 12);
  assert.equal(list[0].model, 'model-29');
});

test('a setup with no model is not remembered', () => {
  assert.deepEqual(rememberProfile([], { provider: 'openai' }, '2026-01-01T00:00:00.000Z'), []);
});

test('exactly one setup is marked as the one in service', () => {
  const list = rememberProfile(rememberProfile([], official), deepseek);
  const marked = profilesWithCurrent(list, deepseek);
  assert.equal(marked.current, profileIdentity(deepseek));
  assert.equal(marked.profiles.filter(item => item.current).length, 1);
  assert.equal(marked.profiles.find(item => item.current).model, 'deepseek-v4.1-flash');
  // Nothing configured yet: nothing is marked, and that is not an error.
  assert.equal(profilesWithCurrent(list, null).profiles.filter(item => item.current).length, 0);
});

test('the remembered entry carries connection metadata but never a key', () => {
  const [entry] = rememberProfile([], { ...deepseek, apiKey: 'sk-should-not-survive', key: 'sk-nope' });
  assert.equal(entry.baseUrl, deepseek.baseUrl);
  assert.equal(entry.provider, 'pupu-custom');
  const serialized = JSON.stringify(entry);
  assert.ok(!serialized.includes('sk-'));
  assert.ok(!/key/i.test(Object.keys(entry).join(',')));
});

test('a switch is refused while a turn is running', () => {
  // Halfway through a run, the config the run started with must not change under it.
  assert.throws(() => refuseWhileWorking(true), /MODEL_BUSY/);
});

test('an idle app switches without complaint', () => {
  assert.doesNotThrow(() => refuseWhileWorking(false));
});
