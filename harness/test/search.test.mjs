import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SearchAccess, nativeSearchProvider } from '../tool/search.mjs';
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
function exaResponse(url, options) {
  if (options.method === 'DELETE') return new Response(null, { status: 204 });
  const body = JSON.parse(options.body);
  if (body.method === 'initialize') return new Response(`event: message\ndata: ${JSON.stringify({ id: 1, result: { protocolVersion: '2025-03-26' } })}\n\n`, { headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'qa-session' } });
  if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
  assert.equal(body.method, 'tools/call'); assert.equal(body.params.name, 'web_search_exa');
  return json({ id: 2, result: { content: [{ type: 'text', text: 'Title: Test news\nURL: https://example.com/news\nPublished: 2026-10-14' }] } });
}
test('provider recognition requires an official origin, not a model name', () => {
  assert.equal(nativeSearchProvider({ provider: 'deepseek', model: 'deepseek-flash' }).name, 'DeepSeek');
  assert.equal(nativeSearchProvider({ provider: 'anthropic', model: 'claude-sonnet' }).name, 'Anthropic');
  assert.equal(nativeSearchProvider({ provider: 'deepseek', baseUrl: 'https://opencode.ai/v1', model: 'deepseek-flash' }), null);
  assert.equal(nativeSearchProvider({ provider: 'pupu-custom', baseUrl: 'https://api.deepseek.com.evil.example', model: 'deepseek-flash' }), null);
});
test('native search returns actual source blocks without calling fallback', async () => {
  const search = new SearchAccess({ fetcher: async (url, options) => {
    assert.equal(url, 'https://api.deepseek.com/anthropic/v1/messages');
    assert.equal(options.headers.Authorization, 'Bearer qa-secret');
    assert.equal(JSON.parse(options.body).tools[0].type, 'web_search_20250305');
    return json({ content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', title: 'Test', url: 'https://example.com/news', page_age: 'today' }] }, { type: 'text', text: 'Test news summary' }] });
  } });
  const result = await search.search('test news', { provider: 'deepseek', model: 'deepseek-flash' }, 'qa-secret');
  assert.equal(result.mode, 'provider-native'); assert.equal(result.results[0].url, 'https://example.com/news');
  assert.ok(!JSON.stringify(result).includes('qa-secret'));
});
test('native unsupported response falls back to Exa without forwarding model credentials', async () => {
  const calls = [];
  const search = new SearchAccess({ fetcher: async (url, options) => {
    calls.push(url);
    if (url.includes('deepseek')) return new Response('unsupported', { status: 400 });
    assert.ok(!JSON.stringify(options).includes('qa-secret'));
    if (options.method !== 'DELETE' && JSON.parse(options.body).method !== 'initialize') assert.equal(options.headers['mcp-session-id'], 'qa-session');
    return exaResponse(url, options);
  } });
  const result = await search.search('test news', { provider: 'deepseek', model: 'deepseek-flash' }, 'qa-secret');
  assert.equal(result.backend, 'Exa'); assert.ok(result.text.includes('example.com/news')); assert.ok(result.fallbackReason.includes('此次不可用'));
  assert.equal(calls[0], 'https://api.deepseek.com/anthropic/v1/messages');
});
test('unconfirmed custom service goes directly to Exa; cancellation prevents fallback', async () => {
  const search = new SearchAccess({ fetcher: async (url, options) => {
    assert.equal(url, 'https://mcp.exa.ai/mcp'); return exaResponse(url, options);
  } });
  assert.equal((await search.search('test news', { provider: 'pupu-custom', baseUrl: 'https://opencode.ai/v1' }, 'qa-secret')).backend, 'Exa');
  const abort = new AbortController(); abort.abort();
  await assert.rejects(search.search('test news', { provider: 'deepseek' }, 'qa-secret', abort.signal), /SEARCH_CANCELLED/);
});
test('native prose without server search evidence never counts as a successful search', async () => {
  const search = new SearchAccess({ fetcher: async (url, options) => url.includes('deepseek') ? json({ content: [{ type: 'text', text: 'I searched, trust me' }] }) : exaResponse(url, options) });
  assert.equal((await search.search('test news', { provider: 'deepseek', model: 'deepseek-flash' }, 'qa-secret')).backend, 'Exa');
});

test('Exa quota notice is a failed search rather than a result', async () => {
  const search = new SearchAccess({ fetcher: async (url, options) => {
    if (options.method === 'POST' && JSON.parse(options.body).method === 'tools/call') {
      return json({ id: 2, result: { content: [{ type: 'text', text: "You've hit Exa's free MCP rate limit. Create your own Exa API key." }] } });
    }
    return exaResponse(url, options);
  } });
  await assert.rejects(search.search('test news', { provider: 'pupu-custom' }, 'qa-secret'), /EXA_RATE_LIMIT/);
});

test('Exa cache is short-lived and rate limits open a bounded cooldown', async () => {
  let now = 0, searches = 0;
  const search = new SearchAccess({ now: () => now, fetcher: async (url, options) => {
    if (options.method === 'POST' && JSON.parse(options.body).method === 'tools/call') searches++;
    return exaResponse(url, options);
  } });
  await search.search('test news', null, '');
  assert.equal((await search.search('test news', null, '')).cached, true); assert.equal(searches, 1);
  now += 60001; await search.search('test news', null, ''); assert.equal(searches, 2);
  let attempts = 0;
  const limited = new SearchAccess({ now: () => now, fetcher: async () => { attempts++; return new Response('', { status: 429 }); } });
  await assert.rejects(limited.search('test news', null, ''), /429/);
  await assert.rejects(limited.search('other news', null, ''), /EXA_RATE_LIMIT/); assert.equal(attempts, 1);
  now += 60001;
  await assert.rejects(limited.search('test news', null, ''), /429/); assert.equal(attempts, 2);
});
