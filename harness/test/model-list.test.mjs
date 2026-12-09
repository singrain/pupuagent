import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchModelList, modelListSupported } from '../model-list.mjs';

// 拉清单是"锦上添花"：拿到就能让用户少猜模型名，拿不到必须干净地退回手填。
// 所以每一种失败都要抛自己的错误码，而不是返回空数组让调用方以为"服务端没有模型"。

const json = (payload, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
});

test('reads the OpenAI shape and sorts the ids', () => {
  return fetchModelList(
    { baseUrl: 'https://relay.example/v1', api: 'openai-completions', key: 'k' },
    { fetchImpl: async () => json({ data: [{ id: 'gpt-4o' }, { id: 'claude-3' }] }) },
  ).then(ids => assert.deepEqual(ids, ['claude-3', 'gpt-4o']));
});

test('answers requests with the Responses style too', async () => {
  const ids = await fetchModelList(
    { baseUrl: 'https://relay.example/v1', api: 'openai-responses', key: 'k' },
    { fetchImpl: async () => json({ data: [{ id: 'o3' }] }) },
  );
  assert.deepEqual(ids, ['o3']);
});

test('drops the models/ prefix some gateways use', async () => {
  const ids = await fetchModelList(
    { baseUrl: 'https://relay.example/v1', api: 'openai-completions', key: 'k' },
    { fetchImpl: async () => json({ models: [{ name: 'models/gemini-2.5-pro' }] }) },
  );
  assert.deepEqual(ids, ['gemini-2.5-pro']);
});

test('de-duplicates when a gateway lists the same id twice', async () => {
  const ids = await fetchModelList(
    { baseUrl: 'https://relay.example/v1', api: 'openai-completions', key: 'k' },
    { fetchImpl: async () => json({ data: [{ id: 'a' }, { id: 'a' }, { id: 'b' }] }) },
  );
  assert.deepEqual(ids, ['a', 'b']);
});

test('refuses protocols it cannot parse instead of guessing', () => {
  assert.equal(modelListSupported('anthropic-messages'), false);
  assert.equal(modelListSupported('google-generative-ai'), false);
  return assert.rejects(
    fetchModelList({ baseUrl: 'https://x/v1', api: 'anthropic-messages', key: 'k' }),
    /MODEL_LIST_UNSUPPORTED/,
  );
});

test('no key means no request at all', () => {
  let called = false;
  return assert.rejects(
    fetchModelList(
      { baseUrl: 'https://x/v1', api: 'openai-completions', key: '' },
      { fetchImpl: async () => { called = true; return json({ data: [] }); } },
    ),
    /MODEL_LIST_NO_KEY/,
  ).then(() => assert.equal(called, false));
});

test('a non-200 is reported with its status, not swallowed', () => {
  return assert.rejects(
    fetchModelList(
      { baseUrl: 'https://x/v1', api: 'openai-completions', key: 'k' },
      { fetchImpl: async () => json({}, 401) },
    ),
    /MODEL_LIST_HTTP_401/,
  );
});

test('an empty list is an error so the caller falls back to manual entry', () => {
  return assert.rejects(
    fetchModelList(
      { baseUrl: 'https://x/v1', api: 'openai-completions', key: 'k' },
      { fetchImpl: async () => json({ data: [] }) },
    ),
    /MODEL_LIST_EMPTY/,
  );
});

test('a network failure is an error, never an empty success', () => {
  return assert.rejects(
    fetchModelList(
      { baseUrl: 'https://x/v1', api: 'openai-completions', key: 'k' },
      { fetchImpl: async () => { throw new Error('boom'); } },
    ),
    /MODEL_LIST_UNREACHABLE/,
  );
});
