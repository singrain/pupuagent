import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelEndpoint, sdkEndpoint, modelErrorCode } from '../api-style.mjs';
import { createCandidate, serviceAccount } from '../model-profiles.mjs';
import { discoverModels } from '../model-list.mjs';

const baseUrl = 'https://opencode.ai/inference/go/openai/v1';
const key = 'fixture-only';
const full = baseUrl + '/chat/completions';
const config = (url, api) => createCandidate({model:'fixture', baseUrl:url, api, key}).config;

test('OpenCode Go forms, legacy profiles and discovery agree on a single versioned root', async () => {
  const fromEndpoint = config(full + '/');
  assert.deepEqual(fromEndpoint, config(baseUrl));
  assert.equal(serviceAccount(fromEndpoint), serviceAccount(config(baseUrl)));
  assert.deepEqual(sdkEndpoint({baseUrl:full}), {baseUrl, api:'openai-completions'});
  const result = await discoverModels({baseUrl:full,key}, {fetchImpl: async (url, init) => {
    assert.equal(url, baseUrl + '/models');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer ' + key);
    return Response.json({data:[{id:'fixture'}, {id:key}]});
  }});
  assert.deepEqual(result, {api:'openai-completions', models:['fixture']});
});

test('SDK paths contain exactly one version and one method, with manual override for ambiguous roots', () => {
  for (const [tail, api, root] of [
    ['/v1/chat/completions','openai-completions','/v1'],
    ['/v1/responses','openai-responses','/v1'],
    ['/v1/messages','anthropic-messages',''],
    ['/v1beta/models/demo:generateContent','google-generative-ai','/v1beta'],
    ['/v1beta/models/demo:streamGenerateContent','google-generative-ai','/v1beta'],
  ]) {
    const host = 'https://relay.example/prefix';
    assert.deepEqual(sdkEndpoint(config(host + tail)), {api,baseUrl:host + root});
  }
  assert.equal(config(baseUrl, 'openai-responses').api, 'openai-responses');
  assert.equal(config(full, 'openai-responses').api, 'openai-responses');
  assert.equal(config('https://api.openai.com').baseUrl,'https://api.openai.com/v1');
  assert.equal(config('https://openrouter.ai').baseUrl,'https://openrouter.ai/api/v1');
  assert.equal(sdkEndpoint({baseUrl:'https://legacy.example'}).baseUrl,'https://legacy.example');
  assert.equal(sdkEndpoint({baseUrl:'https://relay.example/v1/messages',api:'openai-completions'}).api,'anthropic-messages');
});

test('discovery refuses unsafe inputs before fetch and never returns provider error bodies', async () => {
  for (const url of ['http://example.com','https://u:p@example.com','https://example.com/?key=bad','https://example.com/#x','http://localhost:123']) {
    assert.throws(() => modelEndpoint({baseUrl:url},{local:false}), /PUPU_BASE_URL_INVALID/);
  }
  assert.throws(() => config(baseUrl,'not-a-protocol'), /MODEL_PROTOCOL/);
  for (const [status,error] of [[401,'MODEL_AUTH'],[404,'MODEL_LIST_UNAVAILABLE'],[429,'MODEL_RATE_LIMIT']]) {
    const result = await discoverModels({key,baseUrl},{fetchImpl:async()=>new Response(key,{status})});
    assert.deepEqual(result,{api:'openai-completions',models:[],error});
  }
  for (const [message,code] of [['401 unauthorized','MODEL_AUTH'], ['404 model_not_found','MODEL_NOT_FOUND'],
    ['404 not found','MODEL_ADDRESS'], ['415','MODEL_PROTOCOL'], ['fetch failed','MODEL_ADDRESS']]) {
    assert.equal(modelErrorCode(Error(message)),code);
  }
});

test('all four SDKs send the expected request to a local relay', { timeout:30000 }, async t => {
  const { createServer } = await import('node:http');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { AppStore } = await import('../store.mjs');
  const { PiEngine } = await import('../agent/pi-engine.mjs');
  const root = await mkdtemp(join(tmpdir(), 'pupu-endpoint-'));
  const requests = [];
  const server = createServer((req, res) => {
    req.resume();
    requests.push({path:req.url.split('?')[0], headers:req.headers});
    res.writeHead(401, {'content-type':'application/json'});
    res.end(JSON.stringify({error:{message:'401 unauthorized',code:401}}));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(root, {recursive:true, force:true});
  });
  const store = new AppStore(root);
  await store.init();
  const engine = new PiEngine(store);
  await engine.init();
  const host = 'http://127.0.0.1:' + server.address().port;
  for (const [path, auth] of [
    ['/inference/go/openai/v1/chat/completions','authorization'],
    ['/relay/v1/responses','authorization'],
    ['/anthropic/v1/messages','x-api-key'],
    ['/google/v1beta/models/fixture:streamGenerateContent','x-goog-api-key'],
  ]) {
    const input = config(host + path);
    const result = await engine.completeText(input, key, 'OK', {signal:AbortSignal.timeout(5000)});
    const request = requests.shift();
    assert.equal(request?.path, path, result.errorMessage);
    assert.equal(request.headers[auth], auth === 'authorization' ? 'Bearer ' + key : key);
    assert.equal(modelErrorCode(Error(result.errorMessage)), 'MODEL_AUTH');
  }
});

test('Linux web discovery keeps manual input and ignores replies for an earlier service', async () => {
  const { readFileSync } = await import('node:fs');
  const js = readFileSync(new URL('../remote/remote-web/app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../remote/remote-web/index.html', import.meta.url), 'utf8');
  const fields = {};
  const $ = id => {
    assert.ok(html.includes('id="' + id + '"'));
    return fields[id] ??= { value:'', replaceChildren(...items) { this.items = items; } };
  };
  $('linuxProtocol').options = [{value:'openai-responses',textContent:'OpenAI Responses'}];
  $('linuxProtocol').value = 'openai-responses';
  $('linuxUrl').value = baseUrl;
  $('linuxName').value = 'manual';
  const pending = [];
  const request = (path,body) => {
    assert.equal(path, 'linux');
    assert.equal(body.api, 'openai-responses');
    assert.equal(body.action, 'discover');
    const gate = Promise.withResolvers();
    pending.push(gate);
    return gate.promise;
  };
  const setup = js.slice(js.indexOf('let discoveryTimer'),js.indexOf('function renderLinuxModels'));
  const handlers = js.slice(js.indexOf("$('linuxUrl').oninput"), js.indexOf("$('linuxModel').onsubmit"));
  new Function('$','api','tr','Option','modelInfo', setup + handlers)(
    $, request, x=>x, class { constructor(value) { this.value=value; } }, {managed:false});
  $('linuxKey').value = 'first';
  const old = $('linuxDiscover').onclick();
  $('linuxUrl').oninput();
  assert.equal($('linuxKey').value, '');
  $('linuxKey').value = 'second';
  const latest = $('linuxDiscover').onclick();
  pending[1].resolve({api:'openai-responses',models:['new']});
  await latest;
  pending[0].resolve({api:'openai-responses',models:['old']});
  await old;
  assert.deepEqual($('linuxOptions').items.map(item=>item.value), ['new']);
  assert.equal($('linuxName').value, 'manual');
});
