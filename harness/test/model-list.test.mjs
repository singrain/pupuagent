import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchModelList, modelListSupported } from '../model-list.mjs';

// Fetching the list is a bonus: it helps avoid guessing names, and failure must fall back cleanly.
// Every failure throws its own code, never an empty array implying no models.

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

test('all four protocols are supported now', () => {
  for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']) {
    assert.equal(modelListSupported(api), true, api);
  }
  assert.equal(modelListSupported('something-else'), false);
});

test('anthropic authenticates with x-api-key and a version header', async () => {
  let seen;
  const ids = await fetchModelList(
    { baseUrl: 'https://api.anthropic.com/v1', api: 'anthropic-messages', key: 'sk-ant' },
    { fetchImpl: async (url, init) => { seen = { url, init }; return json({ data: [{ id: 'claude-sonnet-4' }] }); } },
  );
  assert.equal(seen.url, 'https://api.anthropic.com/v1/models');
  assert.equal(seen.init.headers['x-api-key'], 'sk-ant');
  assert.equal(seen.init.headers['anthropic-version'], '2023-06-01');
  assert.equal(seen.init.headers.Authorization, undefined);
  assert.deepEqual(ids, ['claude-sonnet-4']);
});

test('gemini authenticates with x-goog-api-key and keeps the key out of the url', async () => {
  let seen;
  const ids = await fetchModelList(
    { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', api: 'google-generative-ai', key: 'AIza' },
    { fetchImpl: async (url, init) => { seen = { url, init }; return json({ models: [{ name: 'models/gemini-2.5-pro' }, { name: 'models/gemini-2.5-flash' }] }); } },
  );
  assert.equal(seen.url, 'https://generativelanguage.googleapis.com/v1beta/models');
  assert.ok(!seen.url.includes('AIza'), 'key must not travel in the URL');
  assert.equal(seen.init.headers['x-goog-api-key'], 'AIza');
  assert.deepEqual(ids, ['gemini-2.5-flash', 'gemini-2.5-pro']);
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
