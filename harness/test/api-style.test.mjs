import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiStyleForUrl, apiStyleFromText } from '../api-style.mjs';

// A relay often lists all four spellings: same path, different protocol;
// a wrong guess gets an unreadable 400.
test('each endpoint shape maps to the protocol it actually speaks', () => {
  const cases = [
    ['https://relay.example/openai/v1/chat/completions', 'openai-completions', 'https://relay.example/openai/v1'],
    ['https://relay.example/openai/v1/responses', 'openai-responses', 'https://relay.example/openai/v1'],
    ['https://relay.example/anthropic/v1/messages', 'anthropic-messages', 'https://relay.example/anthropic/v1'],
    ['https://relay.example/google/v1beta/models/gemini-2.5-pro:generateContent',
      'google-generative-ai', 'https://relay.example/google/v1beta'],
  ];
  for (const [url, api, baseUrl] of cases) {
    const style = apiStyleForUrl(url);
    assert.equal(style.api, api, url);
    assert.equal(style.baseUrl, baseUrl, url);
  }
});

test('a bare base keeps the suffix in the path and still says which family it is', () => {
  assert.deepEqual(apiStyleForUrl('https://relay.example/anthropic/v1'),
    { api: 'anthropic-messages', baseUrl: 'https://relay.example/anthropic/v1' });
  assert.deepEqual(apiStyleForUrl('https://relay.example/google/v1beta'),
    { api: 'google-generative-ai', baseUrl: 'https://relay.example/google/v1beta' });
});

// Pasting only up to the model name also counts; the model name can't stay in a concatenated address.
test('a gemini address that stops at the model name still yields the right base', () => {
  assert.deepEqual(apiStyleForUrl('https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon'),
    { api: 'google-generative-ai', baseUrl: 'https://opencode.ai/inference/go/google/v1beta' });
  assert.deepEqual(apiStyleForUrl('https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:generateContent'),
    { api: 'google-generative-ai', baseUrl: 'https://opencode.ai/inference/go/google/v1beta' });
});

// /openai/v1 may be chat or responses:
// unknown means ask, never pick one and fail.
test('an ambiguous base is left for the user to answer', () => {
  const style = apiStyleForUrl('https://relay.example/openai/v1');
  assert.equal(style.api, null);
  assert.equal(style.baseUrl, 'https://relay.example/openai/v1');
  assert.equal(apiStyleForUrl('https://api.z.ai/api/coding/paas/v4').api, null);
});

test('a trailing slash and the endpoint tail do not leave a double slash behind', () => {
  const style = apiStyleForUrl('https://relay.example/openai/v1/chat/completions/');
  assert.equal(style.baseUrl, 'https://relay.example/openai/v1');
  assert.equal(apiStyleForUrl('https://relay.example/openai/v1/').baseUrl, 'https://relay.example/openai/v1');
});

test('what the user says is understood, and nonsense is not guessed at', () => {
  assert.equal(apiStyleFromText('用 Responses'), 'openai-responses');
  assert.equal(apiStyleFromText('Anthropic Messages'), 'anthropic-messages');
  assert.equal(apiStyleFromText('claude'), 'anthropic-messages');
  assert.equal(apiStyleFromText('gemini'), 'google-generative-ai');
  assert.equal(apiStyleFromText('默认'), 'openai-completions');
  assert.equal(apiStyleFromText('OpenAI'), 'openai-completions');
  assert.equal(apiStyleFromText('OpenAI Responses'), 'openai-responses');
  assert.equal(apiStyleFromText('chat completions'), 'openai-completions');
  assert.equal(apiStyleFromText('随便吧'), null);
});

test('a url that is not a url is refused rather than half-parsed', () => {
  assert.equal(apiStyleForUrl('not a url'), null);
  assert.equal(apiStyleForUrl('ftp://relay.example/v1'), null);
});
