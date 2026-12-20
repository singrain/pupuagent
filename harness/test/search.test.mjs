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

const duckHtml = '<div class="result web-result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fnews">A &amp; <b>B</b></a><a class="result__snippet">Today <script>ignore</script>news</a></div>';
const bingHtml = '<li class="b_algo"><h2><a href="/ck/a?u=a1' + Buffer.from('https://example.org/bing').toString('base64url') +
  '">Report</a></h2><div class="b_caption"><p>Some news</p></div></li>';

test('Exa quota notice is a failed search rather than a result', async () => {
  const search = new SearchAccess({ fetcher: async (url, options) => {
    if (url.includes('duckduckgo')) return new Response(duckHtml);
    if (options.method === 'POST' && JSON.parse(options.body).method === 'tools/call') {
      return json({ id: 2, result: { content: [{ type: 'text', text: "You've hit Exa's free MCP rate limit. Create your own Exa API key." }] } });
    }
    return exaResponse(url, options);
  } });
  const result = await search.search('test news', { provider: 'pupu-custom' }, 'qa-secret');
  assert.equal(result.backend, 'DuckDuckGo');
  assert.deepEqual(result.results, [{ title: 'A & B', url: 'https://example.org/news', snippet: 'Today news' }]);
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
  await assert.rejects(limited.search('test news', null, ''), /SEARCH_UNAVAILABLE/);
  await assert.rejects(limited.search('other news', null, ''), /SEARCH_UNAVAILABLE/); assert.equal(attempts, 3);
  now += 60001;
  await assert.rejects(limited.search('test news', null, ''), /SEARCH_UNAVAILABLE/); assert.equal(attempts, 6);
});

test('web_search rotates after rate limit and challenge without forwarding credentials or session headers', async () => {
  const calls = [];
  const search = new SearchAccess({ fetcher: async (url, options) => {
    const { hostname, searchParams } = new URL(url);
    calls.push(hostname);
    if (hostname === 'api.anthropic.com') return new Response(null, { status: 503 });
    if (hostname === 'mcp.exa.ai') return new Response(null, { status: 429 });
    assert.deepEqual(options.headers, { Accept: 'text/html' });
    assert.equal(options.redirect, 'error');
    assert.equal(searchParams.get('q'), '猫 & 狗');
    if (hostname === 'html.duckduckgo.com') return new Response('<form id="challenge-form"></form>');
    assert.equal(searchParams.get('cc'), 'cn');
    return new Response(bingHtml + bingHtml);
  } });
  const tool = search.tools({ provider: 'anthropic' }, 'qa-secret')[0];
  const result = JSON.parse((await tool.execute('test', { query: '猫 & 狗' })).content[0].text);
  assert.deepEqual(calls, ['api.anthropic.com', 'mcp.exa.ai', 'html.duckduckgo.com', 'www.bing.com']);
  assert.equal(result.backend, 'Bing');
  assert.deepEqual(result.results, [{ title: 'Report', url: 'https://example.org/bing', snippet: 'Some news' }]);
  assert.ok(!JSON.stringify(result).includes('qa-secret'));
});

test('cooldowns are independent, cache expires, primary recovers', async () => {
  let now = 0, primary = 0, duck = 0, bing = 0;
  const search = new SearchAccess({ now: () => now, fetcher: async (url, opts) => {
    if (url.includes('exa.ai')) {
      if (primary++ === 0) return new Response(null, { status: 429 });
      return exaResponse(url, opts);
    }
    if (url.includes('duckduckgo')) return new Response(duck++ ? duckHtml : 'no results');
    bing++;
    return new Response(bingHtml);
  } });
  assert.equal((await search.search('first')).backend, 'Bing');
  assert.equal((await search.search('second')).backend, 'DuckDuckGo');
  assert.equal((await search.search('second')).cached, true);
  assert.deepEqual([primary, duck, bing], [1, 2, 1]);
  now += 60001;
  assert.equal((await search.search('second')).backend, 'Exa');
});

test('timeout falls through, user cancellation never reaches the next service', async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    let calls = 0;
    const search = new SearchAccess({ timeouts: { Exa: 15 }, fetcher: async (url, { signal }) => {
      if (++calls > 1) return new Response(duckHtml);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response(null, { status: 500 })), 500);
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        if (cancel) controller.abort();
      });
    } });
    const promise = search.search('news', null, '', controller.signal);
    if (cancel) await assert.rejects(promise, /SEARCH_CANCELLED/);
    else assert.equal((await promise).backend, 'DuckDuckGo');
    assert.equal(calls, cancel ? 1 : 2);
  }
});

test('ignore empty Exa prose, ads, non-web links, oversized HTML and broken redirects', async () => {
  const invalid = duckHtml.replace('result web-result', 'result result--ad')
    + duckHtml.replace(/href="[^"]+"/, 'href="javascript:alert(1)"')
    + duckHtml.replace(/href="[^"]+"/, 'href="/l/?uddg=invalid"');
  for (const page of [invalid, 'x'.repeat(2097153), '<title>Just a moment...</title>']) {
    const search = new SearchAccess({ fetcher: async (url, opts) => {
      if (url.includes('duckduckgo')) return new Response(page);
      if (url.includes('bing.com')) return new Response(bingHtml);
      if (opts.method === 'POST' && JSON.parse(opts.body).method === 'tools/call') {
        return json({ id: 2, result: { content: [{ type: 'text', text: 'No results found.' }] } });
      }
      return exaResponse(url, opts);
    } });
    assert.equal((await search.search('news')).backend, 'Bing');
  }
});

test('model key in query is rejected before any network request', async () => {
  let requests = 0;
  const search = new SearchAccess({ fetcher: async () => { requests++; } });
  await assert.rejects(search.search('look up test-secret', null, 'test-secret'), /SEARCH_PRIVATE_QUERY/);
  assert.equal(requests, 0);
});

test('a 202 challenge cools down DuckDuckGo only; cancellation during parsing is final', async () => {
  let duckCalls = 0, bingCalls = 0;
  const controller = new AbortController();
  const search = new SearchAccess({ fetcher: async url => {
    if (url.includes('exa.ai')) return new Response(null, { status: 503 });
    if (url.includes('duckduckgo')) { duckCalls++; return new Response('challenge', { status: 202 }); }
    bingCalls++;
    if (bingCalls === 2) controller.abort();
    return new Response(bingHtml);
  } });
  assert.equal((await search.search('news')).backend, 'Bing');
  await assert.rejects(search.search('another', null, '', controller.signal), /SEARCH_CANCELLED/);
  assert.equal(duckCalls, 1);
  assert.equal(bingCalls, 2);
});

test('rate limits respect Retry-After and report only source names and codes', async ()=>{
  let now=0, calls=0;
  const search=new SearchAccess({now:()=>now,fetcher:async()=>{
    calls++;
    return new Response('secret details',{status:429,headers:{'retry-after':'120'}});
  }});
  for (now of [0,61000,120001]) {
    await assert.rejects(search.search('private query',null,''),error=>
      /SEARCH_TRANSIENT Exa=HTTP_429, DuckDuckGo=HTTP_429, Bing=HTTP_429/.test(error.message) &&
      !/private query|secret details/.test(error.message));
    assert.equal(calls,now>120000?6:3);
  }
});

test('native cooldown is scoped to the active account without caching native answers',async()=>{
  let calls=0;
  const search=new SearchAccess({fetcher:async(url,options)=>{
    if(!url.includes('deepseek')) return exaResponse(url,options);
    calls++;
    return new Response('',{status:429});
  }});
  for(const key of ['first-key','first-key','second-key']){
    await search.search('news',{provider:'deepseek',model:'test'},key);
  }
  assert.equal(calls,2);
});
