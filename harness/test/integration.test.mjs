import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AppStore } from '../store.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
import { Companion, friendlyError } from '../agent/companion.mjs';
import { SessionHistory } from '../store/history.mjs';

async function fixture(t, engineOptions) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-pi-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AppStore(root); await store.init();
  const engine = new PiEngine(store, engineOptions); await engine.init();
  return { root, store, engine, companion: new Companion(store, engine) };
}

test('slow first response and successor prefill use response budget, not stream gap', async t => {
  let requests = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain test-only request */ }
    const index = ++requests;
    await new Promise(resolve => setTimeout(resolve, 80));
    stream(res, index === 1 ? { role: 'assistant', tool_calls: [{ index: 0, id: 'done-state', type: 'function',
      function: { name: 'report_task_state', arguments: JSON.stringify({ state: 'completed', reason: 'fixture done' }) } }] }
      : { role: 'assistant', content: 'slow but healthy' }, index === 1 ? 'tool_calls' : 'stop');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { engine } = await fixture(t, { responseTimeoutMs: 500, streamTimeoutMs: 30 });
  const result = await engine.run({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-only', 'fixture');
  assert.equal(result, 'slow but healthy'); assert.equal(requests, 2);
});

test('response watchdog reports a timeout separately from cancellation or network failure', async t => {
  const server = createServer(async req => { for await (const _ of req) { /* never respond */ } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { engine } = await fixture(t, { responseTimeoutMs: 60, streamTimeoutMs: 30 });
  await assert.rejects(engine.run({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-only', 'fixture'), /MODEL_RESPONSE_TIMEOUT/);
});

test('a stalled partial stream retains its shorter inactivity deadline', async t => {
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain */ }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: 'partial', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'partial' }, finish_reason: null }] })}\n\n`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { engine } = await fixture(t, { responseTimeoutMs: 500, streamTimeoutMs: 40 });
  const started = performance.now();
  await assert.rejects(engine.run({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-only', 'fixture'), /MODEL_RESPONSE_TIMEOUT/);
  assert.ok(performance.now() - started < 400);
});
test('a provider 402 is reported as an empty balance, not a network failure', async t => {
  // DeepSeek answers an empty prepaid balance with HTTP 402, which carries no 429 or "quota" text.
  // The mapping is only worth anything if it survives the real SDK error object, so this drives
  // the actual request path instead of handing friendlyError a sentence we made up.
  let requests = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain the rejected request body */ }
    requests++;
    res.writeHead(402, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Insufficient Balance', type: 'unknown_error' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { engine } = await fixture(t);
  const error = await engine.run({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-only', 'fixture')
    .then(() => null, failure => failure);
  assert.ok(error, 'a 402 must not resolve as a reply');
  assert.ok(requests >= 1, 'the request really reached the provider');
  assert.match(friendlyError(error), /余额不够/);
  assert.doesNotMatch(friendlyError(error), /网络或服务暂时不可用/);
});

async function allText(root) {
  let text = '';
  for (const file of await readdir(root, { withFileTypes: true })) {
    text += file.isDirectory() ? await allText(join(root, file.name)) : await readFile(join(root, file.name), 'utf8');
  }
  return text;
}
function stream(res, delta, finish = 'stop') {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const item of [delta, {}]) {
    res.write(`data: ${JSON.stringify({ id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1,
      model: 'pupu-test', choices: [{ index: 0, delta: item, finish_reason: item === delta ? null : finish }] })}\n\n`);
  }
  res.end('data: [DONE]\n\n');
}

// The model fixture also answers the independent, read-only completion review.
// It cannot run the scenario's task tools or affect its execution request counts.
function completionCheck(body, res) {
  if (body.tools?.length !== 1 || body.tools[0].function?.name !== 'report_task_state' || !body.messages.some(m => m.role === 'system' && String(m.content).includes('只读收尾检查器'))) return false;
  stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture-completion-check', type: 'function',
    function: { name: 'report_task_state', arguments: JSON.stringify({ state: 'completed', reason: 'Fixture scenario has no remaining steps' }) } }] }, 'tool_calls');
  return true;
}

test('real PI SDK: conversational setup, streamed reply, memory tool and restart', async t => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw); if (completionCheck(body, res)) return; requests.push(body);
    assert.equal(req.headers.authorization, 'Bearer pupu-test-secret');
    const last = body.messages.at(-1);
    if (last.role === 'user' && JSON.stringify(last.content).includes('记住')) {
      stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'call-memory', type: 'function',
        function: { name: 'remember_fact', arguments: '{"fact":"用户喜欢简短的回答"}' } }] }, 'tool_calls');
    } else {
      stream(res, { role: 'assistant', content: last.role === 'tool' ? '我记住啦。' : '你好，我是 Pupu。' });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { root, store, companion, engine } = await fixture(t);
  engine.network = { tools: () => [] }; // Simulate the previous memory-only release.
  assert.equal((await companion.init('')).configured, false);
  await companion.send('自定义服务');
  await companion.send(`http：//127.0.0.1：${server.address().port}/v1`);
  assert.equal((await companion.send('OpenAI')).stage, 'model');
  assert.equal((await companion.send('pupu-test')).sensitive, true);
  const connected = await companion.send('pupu-test-secret');
  assert.equal(connected.acceptedKey, true);
  assert.equal(connected.configured, true);
  let streamed = '';
  const reply = await companion.send('你好', delta => streamed += delta);
  assert.equal(reply.text, streamed);
  assert.ok(streamed.includes('Pupu'));
  assert.ok(requests.at(-1).messages.some(m => m.role === 'system' && m.content.includes('温暖')));
  await companion.send('请记住我喜欢简短的回答');
  assert.equal(store.memories[0].text, '用户喜欢简短的回答');
  assert.equal((await store.memorySource(store.memories[0].id)).text, '请记住我喜欢简短的回答');
  assert.equal(store.memories[0].source.type, 'session');
  assert.ok((await companion.send('查看记忆')).text.includes('简短'));
  const restored = new AppStore(root); await restored.init();
  const nextEngine = new PiEngine(restored); await nextEngine.init();
  const next = new Companion(restored, nextEngine);
  assert.equal((await next.init('pupu-test-secret')).configured, true);
  await next.send('你还记得我吗');
  const lastRequest = requests.at(-1);
  assert.equal(lastRequest.messages.filter(m => m.role === 'system').length, 1, 'resumed history uses one authoritative host system prompt');
  assert.ok(lastRequest.tools.some(t => t.function.name === 'weather_query'), 'resumed old conversation receives newly available tools');
  assert.ok(lastRequest.messages.length > 3, 'PI persisted conversation survives restart');
  assert.ok(JSON.stringify(lastRequest.messages.filter(m => m.role === 'user').at(-1).content).includes('用户喜欢简短的回答'));
  assert.ok(!(await allText(root)).includes('pupu-test-secret'), 'credential never enters app data or PI sessions');
  await next.send('忘记简短');
  assert.equal(restored.memories.length, 0);
});

test('failed connection does not replace a working configuration or persist key', async t => {
  const { root, store, companion, engine } = await fixture(t);
  const original = { provider: 'deepseek', model: engine.modelNames('deepseek')[0] };
  await store.saveConfig(original); await companion.init('old-secret');
  engine.run = async () => { throw new Error('401 unauthorized sk-invalid-test-key'); };
  await companion.send('更换模型'); await companion.send('DeepSeek');
  await companion.send(original.model);
  const failed = await companion.send('sk-invalid-test-key');
  assert.equal(failed.sensitive, true);
  assert.ok(!failed.text.includes('sk-invalid'));
  assert.deepEqual(store.config, original);
  assert.ok(!(await allText(root)).includes('sk-invalid'));
  const cancelled = await companion.send('取消设置');
  assert.equal(cancelled.configured, true);
});

// The user's chosen protocol must reach the SDK as-is: four protocols, four paths and
// auth headers; defaulting to chat/completions leaves only one working.
test('a custom endpoint keeps the protocol the user chose', async t => {
  const { engine } = await fixture(t);
  for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']) {
    const model = await engine.model({
      provider: 'pupu-custom', model: 'glm-5.3',
      baseUrl: 'https://relay.example/anthropic/v1', api,
    }, 'test-key');
    assert.equal(model.api, api);
    // The Anthropic client appends /v1/messages; other clients keep the version in their base.
    assert.equal(model.baseUrl, api === 'anthropic-messages'
      ? 'https://relay.example/anthropic' : 'https://relay.example/anthropic/v1');
  }
});

test('custom endpoints reject credentials in URL; secret memory is rejected', async t => {
  const { companion, store } = await fixture(t);
  await companion.init(''); await companion.send('自定义服务');
  assert.equal((await companion.send('https://host.example/v1?api_key=abc')).stage, 'url');
  assert.equal((await companion.send('http://public.example/v1')).stage, 'url');
  await assert.rejects(store.remember('我的密钥是 abc'));
  assert.equal(store.memories.length, 0);
});

// One relay often lists all four. Bare roots where two protocols are possible
// (/openai/v1) must ask; recognisable ones needn't.
test('the setup asks about the protocol only when the address cannot say it', async t => {
  const { companion } = await fixture(t);
  await companion.init('');
  await companion.send('自定义服务');

  const asked = await companion.send('https://relay.example/openai/v1');
  assert.equal(asked.stage, 'api');
  const said = await companion.send('Responses');
  assert.equal(said.stage, 'model');
  assert.equal(companion.pending.api, 'openai-responses');
  assert.equal(companion.pending.baseUrl, 'https://relay.example/openai/v1');

  await companion.send('取消设置');
  await companion.send('自定义服务');
  const anthropic = await companion.send('https://relay.example/anthropic/v1');
  assert.equal(anthropic.stage, 'model', 'a path that already says Anthropic is not asked about again');
  assert.equal(companion.pending.api, 'anthropic-messages');
});

test('PI schedules an action and later invokes a real file tool in a separate session', async t => {
  const { mkdir } = await import('node:fs/promises');
  const { FileAccess } = await import('../store/files.mjs');
  const { Scheduler } = await import('../scheduler/scheduler.mjs');
  const { root, store, engine, companion } = await fixture(t);
  const workspace = `${root}-workspace`; await mkdir(workspace);
  t.after(() => rm(workspace, { recursive: true, force: true }));
  engine.files = new FileAccess(root); await engine.files.setRoots([workspace]);
  const notices = [], requests = [];
  const server = createServer(async (req,res) => {
    let raw=''; for await (const bytes of req) raw += bytes;
    const body=JSON.parse(raw); if (completionCheck(body, res)) return; requests.push(body);
    const last=body.messages.at(-1);
    if(last.role==='user' && JSON.stringify(last.content).includes('schedule a note')) {
      stream(res,{role:'assistant',tool_calls:[{index:0,id:'schedule',type:'function',function:{name:'schedule_task',arguments:JSON.stringify({kind:'action',title:'Write note',text:'create file now',dueAt:new Date(Date.now()+5000).toISOString()})}}]},'tool_calls');
    } else if(last.role==='user' && JSON.stringify(last.content).includes('create file now')) {
      stream(res,{role:'assistant',tool_calls:[{index:0,id:'write',type:'function',function:{name:'file_write',arguments:JSON.stringify({path:join(workspace,'scheduled.txt'),content:'Created by PI scheduled action'})}}]},'tool_calls');
    } else stream(res,{role:'assistant',content:'Done.'});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const config={provider:'pupu-custom',model:'pupu-test',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,api:'openai-completions'};
  await store.saveConfig(config); await companion.init('test-secret');
  engine.scheduler = new Scheduler(root,{execute:task=>engine.run(config,'test-secret',task.text,()=>{},false,{taskId:task.id}),notify:notice=>notices.push(notice)});
  await engine.scheduler.init();
  assert.ok((await companion.send('what harness and model do you use?')).text.includes('pupu-test'));
  await companion.send('schedule a note');
  assert.equal(engine.scheduler.tasks.length,1);
  engine.scheduler.now=()=>Date.now()+10000;
  await engine.scheduler.runDue();
  assert.equal(await readFile(join(workspace,'scheduled.txt'),'utf8'),'Created by PI scheduled action');
  assert.ok(notices[0].text.includes('已完成'));
  assert.ok(!requests.at(-1).tools.some(tool=>tool.function.name==='schedule_task'));
  assert.ok(await readFile(join(root,'active-session.json'),'utf8'));
  assert.ok(await readFile(join(root,`task-session-${engine.scheduler.tasks[0].id}.json`),'utf8'));
});

test('real PI SDK calls weather tool and receives source-backed data', async t => {
  const { NetworkAccess } = await import('../tool/network.mjs');
  const { store,engine,companion } = await fixture(t);
  engine.network = new NetworkAccess(async url => ({url,fetchedAt:'2026-10-14T08:00:00Z',type:'application/json',body:JSON.stringify(url.includes('geocoding') ?
    {results:[{name:'深圳',country:'中国',latitude:22.55,longitude:114.07}]} : {timezone:'Asia/Shanghai',current:{temperature_2m:27},current_units:{temperature_2m:'°C'}})}));
  let toolResult;
  const server = createServer(async(req,res) => {
    let raw=''; for await(const bytes of req) raw+=bytes;
    const body=JSON.parse(raw),last=body.messages.at(-1);
    if (completionCheck(body, res)) return;
    assert.ok(body.tools.some(t=>t.function.name==='weather_query'));
    if(last.role==='user') stream(res,{role:'assistant',tool_calls:[{index:0,id:'weather',type:'function',function:{name:'weather_query',arguments:'{"city":"Shenzhen"}'}}]},'tool_calls');
    else { toolResult=last.content; stream(res,{role:'assistant',content:'深圳27°C，来源Open-Meteo。'}); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await store.saveConfig({provider:'pupu-custom',model:'pupu-test',baseUrl:`http://127.0.0.1:${server.address().port}/v1`});
  await companion.init('test-secret');
  assert.ok((await companion.send('查深圳天气')).text.includes('27°C'));
  assert.ok(toolResult.includes('Open-Meteo')); assert.ok(toolResult.includes('2026-10-14T08:00:00Z'));
});

test('real PI SDK searches through the fallback tool and preserves all quick actions', async t => {
  const { store,engine,companion } = await fixture(t);
  let result;
  engine.search.exa = async query => ({ backend: 'Exa', mode: 'pupu-search', fetchedAt:'2026-10-14T10:00:00Z', text:`${query}\nURL: https://example.com/news\nPublished: 2026-10-14` });
  const server = createServer(async(req,res) => {
    let raw=''; for await(const bytes of req) raw+=bytes;
    const body=JSON.parse(raw),last=body.messages.at(-1);
    if (completionCheck(body, res)) return;
    if(last.role==='user') stream(res,{role:'assistant',tool_calls:[{index:0,id:'search',type:'function',function:{name:'web_search',arguments:'{"query":"test news today"}'}}]},'tool_calls');
    else { result=last.content; stream(res,{role:'assistant',content:'Found test news: https://example.com/news'}); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await store.saveConfig({provider:'pupu-custom',model:'pupu-test',baseUrl:`http://127.0.0.1:${server.address().port}/v1`});
  const view = await companion.init('test-secret');
  for (const action of ['计划','查看记忆','授权文件夹','查看任务','设置模型']) assert.ok(view.suggestions.includes(action));
  assert.ok(!view.suggestions.includes('跳一下'));
  assert.equal((await companion.send('休息一下')).mood,'sleep');
  assert.ok((await companion.send('search test news')).text.includes('example.com/news'));
  assert.ok(result.includes('Exa')); assert.ok(result.includes('2026-10-14'));
});

test('real PI SDK continues selected history, isolates a new chat and retains shared memory', async t => {
  const { SessionHistory } = await import('../store/history.mjs');
  const { root, store, engine } = await fixture(t);
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw); if (completionCheck(body, res)) return; requests.push(body);
    stream(res, { role: 'assistant', content: '测试回复' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = { provider: 'pupu-custom', model: 'pupu-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  await store.remember('测试用户喜欢简短回复');
  const history = new SessionHistory(root);
  const first = await history.create();
  await engine.run(config, 'test-secret', 'alpha-topic');
  const second = await history.create();
  await engine.run(config, 'test-secret', 'beta-topic');
  assert.ok(!JSON.stringify(requests.at(-1).messages).includes('alpha-topic'));
  assert.ok(JSON.stringify(requests.at(-1).messages).includes('测试用户喜欢简短回复'));
  await history.open(first.id, true);
  await engine.run({ ...config, model: 'another-test-model' }, 'test-secret', 'continue-alpha');
  const resumed = JSON.stringify(requests.at(-1).messages);
  assert.ok(resumed.includes('alpha-topic')); assert.ok(!resumed.includes('beta-topic'));
  assert.equal((await history.open(second.id)).messages[0].text, 'beta-topic');
});

test('identity shortcut does not hijack model-related tasks or quoted capability text', async t => {
  const { store, companion, engine } = await fixture(t);
  await store.saveConfig({ provider: 'pupu-custom', model: 'test' });
  await companion.init('test-secret');
  const sent = [];
  engine.run = async (_config, _key, message) => { sent.push(message); return `模型收到：${message}`; };
  for (const message of ['帮我比较什么模型适合写代码', '你刚才说我的能力是这些，请继续上一个任务', '解释 harness 的设计', '你能做什么这个标题改一下']) {
    assert.equal((await companion.send(message)).text, `模型收到：${message}`);
  }
  assert.equal(sent.length, 4);
  for (const message of ['我的能力', '你用的什么模型？', '你是什么框架', 'what harness and model do you use?']) {
    assert.match((await companion.send(message)).text, /PI SDK/);
  }
  assert.equal(sent.length, 4);
});

test('a truncated current attempt never returns an earlier assistant answer after PI recovery', { timeout: 20000 }, async t => {
  const { store, engine, companion } = await fixture(t);
  let truncate = false;
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* Drain the isolated test request. */ }
    stream(res, truncate ? { role: 'assistant', reasoning_content: '…' } :
      { role: 'assistant', content: 'OLD_ANSWER_MUST_NOT_REAPPEAR' }, truncate ? 'length' : 'stop');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = { provider: 'pupu-custom', model: 'pupu-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  await store.saveConfig(config); await companion.init('test-secret');
  assert.equal(await engine.run(config, 'test-secret', 'first topic'), 'OLD_ANSWER_MUST_NOT_REAPPEAR');
  truncate = true;
  const result = await companion.send('new unrelated question');
  assert.ok(!result.text.includes('OLD_ANSWER_MUST_NOT_REAPPEAR'));
  assert.match(result.text, /太长|有效内容|没连上/);
});

test('long default chat compacts within a small model budget and keeps full visible history', { timeout: 20000 }, async t => {
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const { SessionHistory } = await import('../store/history.mjs');
  const { root, store, engine } = await fixture(t);
  const history = new SessionHistory(root);
  const first = await history.create();
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  const usage = { input: 27000, output: 1000, cacheRead: 0, cacheWrite: 0, totalTokens: 28000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  for (let i = 0; i < 24; i++) {
    manager.appendMessage({ role: 'user', content: `old topic ${i}: ` + 'test '.repeat(600), timestamp: Date.now() });
    manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'old answer ' + 'data '.repeat(600) }],
      api: 'openai-completions', provider: 'pupu-custom', model: 'pupu-test', stopReason: 'stop', usage, timestamp: Date.now() });
  }
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw); if (completionCheck(body, res)) return; requests.push(body);
    const isReply = JSON.stringify(body.messages.at(-1).content).includes('LATEST_QUESTION');
    stream(res, { role: 'assistant', content: isReply ? 'LATEST_ANSWER' : 'Summary: prior test topics; no pending task.' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = { provider: 'pupu-custom', model: 'pupu-test', contextWindow: 32000, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  assert.equal(await engine.run(config, 'test-secret', 'LATEST_QUESTION'), 'LATEST_ANSWER');
  assert.ok(requests.length >= 2, 'summary request precedes current turn');
  const final = requests.at(-1);
  assert.ok(JSON.stringify(final.messages).length < 65000, 'old full transcript is compacted before sending');
  assert.ok((final.max_tokens ?? final.max_completion_tokens) > 1, 'reply has an output budget');
  assert.equal((await history.open(first.id)).messages.length, 50, 'all original turns remain in UI history');
});

test('configured OpenCode DeepSeek uses 1M and does not compact a 40K chat', async t => {
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const { SessionHistory } = await import('../store/history.mjs');
  const { root, engine } = await fixture(t);
  await new SessionHistory(root).create();
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: 'old question', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'old answer' }],
    api: 'openai-completions', provider: 'pupu-custom', model: 'deepseek-v4.1-flash', stopReason: 'stop',
    usage: { input: 39000, output: 1000, cacheRead: 0, cacheWrite: 0, totalTokens: 40000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() });
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    requests.push(JSON.parse(raw)); stream(res, { role: 'assistant', content: 'current answer' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = { provider: 'pupu-custom', model: 'deepseek-v4.1-flash', baseUrl: 'https://opencode.ai/inference/go/v1' };
  const resolveModel = engine.model.bind(engine);
  engine.model = async (...args) => {
    const model = await resolveModel(...args);
    assert.equal(model.contextWindow, 1_000_000);
    // Send test messages ONLY to the local fixture, never the real provider.
    return { ...model, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  };
  assert.equal(await engine.run(config, 'test-secret', 'current question'), 'current answer');
  assert.equal(requests.length, 1, 'no premature summarization');
  assert.equal(engine.runtimeInfo(config).compaction.threshold, 600000);
  assert.equal(requests[0].max_tokens ?? requests[0].max_completion_tokens, 16384);
});

test('transient 429 retries the failed model call and never repeats a completed tool', async t => {
  const { root, engine } = await fixture(t);
  let remembers = 0, calls = 0;
  engine.store.remember = async () => { remembers++; };
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw); if (completionCheck(body, res)) return; calls++;
    if (calls === 1) stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'remember-once', type: 'function', function: { name: 'remember_fact', arguments: '{"fact":"test preference"}' } }] }, 'tool_calls');
    else if (calls === 2) { res.writeHead(429, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'rate limit exceeded', type: 'rate_limit_error' } })); }
    else {
      assert.ok(body.messages.some(message => message.role === 'tool'));
      stream(res, { role: 'assistant', content: 'Saved once.' });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = { provider: 'pupu-custom', model: 'pupu-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  assert.equal(await engine.run(config, 'test-secret', 'remember test preference'), 'Saved once.');
  assert.equal(calls, 3); assert.equal(remembers, 1);
});

test('completed command result survives a failed model follow-up without rerunning command', async t => {
  const { engine, root } = await fixture(t);
  const { Type } = await import('@earendil-works/pi-ai');
  let commands = 0, calls = 0;
  engine.commands = { tools: () => [{ name: 'run_command', label: 'test', description: 'test command', parameters: Type.Object({}),
    execute: async () => { commands++; return { content: [{ type: 'text', text: JSON.stringify({ exitCode: 0, output: 'COMMAND_ALREADY_DONE' }) }], details: {} }; } }] };
  const server = createServer(async (req, res) => {
    let raw=''; for await (const part of req) raw+=part;
    if (completionCheck(JSON.parse(raw), res)) return; calls++;
    if (calls === 1) stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'command-once', type: 'function', function: { name: 'run_command', arguments: '{}' } }] }, 'tool_calls');
    else { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'follow-up unavailable' } })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const answer = await engine.run({ provider: 'pupu-custom', model: 'pupu-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-secret', 'run safe test');
  assert.ok(answer.includes('命令结果都保留着')); assert.ok(!answer.includes('COMMAND_ALREADY_DONE'));
  assert.equal(commands, 1); assert.equal(calls, 2);
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const log = await readFile(pointer.path, 'utf8');
  assert.ok(log.includes('COMMAND_ALREADY_DONE')); // Raw result remains in PI, not the UI fallback.
  const records = log.trim().split('\n').map(line => JSON.parse(line));
  const status = records.find(e => e.customType === 'pupu-run-interrupted');
  assert.equal(status.data.code, 'MODEL_ERROR'); assert.equal(status.data.commandCount, 1);
  assert.ok(!JSON.stringify(status).includes('follow-up unavailable'));
  const history = new SessionHistory(root);
  const opened = await history.open((await history.list()).activeId);
  assert.equal(opened.messages.at(-1).text, answer);
  assert.ok(!JSON.stringify(opened.messages).includes('COMMAND_ALREADY_DONE'));
  assert.equal((await new SessionHistory(root).open(opened.id)).messages.at(-1).text, answer);
});

test('an earlier spoken progress message does not disable retry after a completed command', async t => {
  const { engine, root } = await fixture(t);
  const { Type } = await import('@earendil-works/pi-ai');
  let commands = 0, calls = 0;
  engine.commands = { tools: () => [{ name: 'run_command', label: 'fixture', description: 'fixture', parameters: Type.Object({}),
    execute: async () => { commands++; return { content: [{ type: 'text', text: 'COMPLETED_ONCE' }], details: {} }; } }] };
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw); if (completionCheck(body, res)) return; calls++;
    if (calls === 1) stream(res, { role: 'assistant', content: '我先检查一下。', tool_calls: [{ index: 0, id: 'only-once', type: 'function',
      function: { name: 'run_command', arguments: '{}' } }] }, 'tool_calls');
    else if (calls === 2) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'service temporarily unavailable' } })); }
    else {
      assert.ok(body.messages.some(m => m.role === 'tool' && String(m.content).includes('COMPLETED_ONCE')));
      stream(res, { role: 'assistant', content: '检查好了，结果正常。' });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const spoken = [];
  const result = await engine.run({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
    'test-only', '检查并报告', () => {}, false, { onMessage: text => spoken.push(text) });
  assert.equal(result, '检查好了，结果正常。');
  assert.equal(commands, 1); assert.equal(calls, 3);
  assert.deepEqual(spoken, ['我先检查一下。', '检查好了，结果正常。']);
  assert.ok(!(await allText(root)).includes('pupu-run-interrupted'));
});

for (const scenario of ['retry-exhausted', 'partial-answer', 'cancelled']) {
  test(`command follow-up ${scenario} preserves results and never restarts the command`, async t => {
    const { engine, root } = await fixture(t);
    const { Type } = await import('@earendil-works/pi-ai');
    let commands = 0, calls = 0;
    engine.commands = { tools: () => [{ name: 'run_command', label: 'fixture', description: 'fixture', parameters: Type.Object({}),
      execute: async () => { commands++; return { content: [{ type: 'text', text: 'PRIVATE_RESULT_FIXTURE' }], details: {} }; } }] };
    const server = createServer(async (req, res) => {
      let raw = ''; for await (const part of req) raw += part;
      const body = JSON.parse(raw); if (completionCheck(body, res)) return; calls++;
      if (calls === 1) stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'once', type: 'function',
        function: { name: 'run_command', arguments: '{}' } }] }, 'tool_calls');
      else if (scenario === 'cancelled') {
        await engine.abort(); res.end();
      } else if (scenario === 'partial-answer') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ id: 'partial', object: 'chat.completion.chunk', created: 1,
          model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '部分回答' }, finish_reason: null }] })}\n\n`);
        setTimeout(() => res.destroy(), 30);
      } else {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: '503 service unavailable' } }));
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const answer = await engine.run({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
      'test-only', 'fixture');
    // retry-exhausted: 1 tool round + 5 failed attempts, each with 2 provider retries
    // → 1 + 5×3 = 16.
    assert.equal(commands, 1); assert.equal(calls, scenario === 'retry-exhausted' ? 16 : 2);
    assert.equal(engine.lastRunCompleted, false);
    assert.ok(!answer.includes('PRIVATE_RESULT_FIXTURE'));
    const history = new SessionHistory(root);
    const opened = await history.open((await history.list()).activeId);
    assert.equal(opened.messages.at(-1).text, answer);
    if (scenario === 'cancelled') assert.ok(answer.includes('先停下'));
    else assert.ok(answer.includes('还没做完'));
  });
}

test('assistant intermediate messages stream before the multi-step turn finishes', async t => {
  const { engine } = await fixture(t);
  const completed = []; let calls = 0;
  const server = createServer(async (req, res) => {
    let raw=''; for await (const part of req) raw+=part;
    if (completionCheck(JSON.parse(raw), res)) return; calls++;
    if (calls === 1) stream(res, { role: 'assistant', content: 'Step one is starting.', tool_calls: [{ index: 0, id: 'memory-step', type: 'function', function: { name: 'remember_fact', arguments: '{"fact":"test only"}' } }] }, 'tool_calls');
    else { assert.deepEqual(completed, ['Step one is starting.']); stream(res, { role: 'assistant', content: 'All finished.' }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.equal(await engine.run({ provider: 'pupu-custom', model: 'pupu-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-secret', 'start test', () => {}, false, { onMessage: text => completed.push(text) }), 'All finished.');
  assert.deepEqual(completed, ['Step one is starting.', 'All finished.']);
});

test('targeted collaboration keeps write tools in its exact session and preserves active chat', async t => {
  const { SessionHistory } = await import('../store/history.mjs');
  const { FileAccess } = await import('../store/files.mjs');
  const { root, store, engine } = await fixture(t);
  const history = new SessionHistory(root);
  const one = await history.create(), target = await history.target(one.id);
  const two = await history.create();
  const pointer = await readFile(join(root, 'active-session.json'), 'utf8');
  await (await import('node:fs/promises')).mkdir(`${root}/allowed`);
  engine.files = new FileAccess(root); await engine.files.setRoots([`${root}/allowed`]);
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    requests.push(JSON.parse(raw)); stream(res, { role: 'assistant', content: 'Codex notification received' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = { provider: 'pupu-custom', model: 'pupu-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  await store.saveConfig(config);
  await engine.run(config, 'test-key', 'Codex: review result', () => {}, false, { existingSession: target, notification: true });
  assert.equal(await readFile(join(root, 'active-session.json'), 'utf8'), pointer);
  assert.equal((await history.list()).activeId, two.id);
  assert.equal((await history.list()).items.length, 2);
  assert.ok((await history.open(one.id)).messages.some(m => m.text === 'Codex notification received'));
  assert.equal((await history.open(two.id)).messages.length, 0);
  assert.ok(requests[0].tools.length > 0);
  assert.ok(requests[0].tools.every(t => ['file_read','file_ls','file_search','file_write','file_edit','file_move','report_task_state','capability_help'].includes(t.function.name)));
  assert.ok(requests[0].messages[0].content.includes('本机协作消息'));
  await assert.rejects(engine.run(config, 'test-key', 'no fallback', () => {}, false,
    { existingSession: { ...target, id: 'wrong' }, notification: true }), /SESSION_NOT_FOUND/);
  assert.equal(requests.length, 1);
});

test('an interrupted command in a collaboration stays in that session without changing the active chat', async t => {
  const { engine, root } = await fixture(t);
  const { Type } = await import('@earendil-works/pi-ai');
  const history = new SessionHistory(root), original = await history.create();
  const target = await history.target(original.id), active = await history.create();
  const pointer = await readFile(join(root, 'active-session.json'), 'utf8');
  let commands = 0, calls = 0;
  engine.commands = { tools: () => [{ name: 'run_command', label: 'fixture', description: 'fixture', parameters: Type.Object({}),
    execute: async () => { commands++; return { content: [{ type: 'text', text: 'SAVED_PRIVATE_RESULT' }], details: {} }; } }] };
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    if (completionCheck(JSON.parse(raw), res)) return; calls++;
    if (calls === 1) stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'once', type: 'function',
      function: { name: 'run_command', arguments: '{}' } }] }, 'tool_calls');
    else { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: '401 unauthorized' } })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const answer = await engine.run({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
    'test-only', 'fixture notification', () => {}, false, { notification: true, existingSession: target });
  assert.equal(commands, 1); assert.equal(calls, 2);
  assert.ok(answer.includes('身份验证'));
  assert.equal(await readFile(join(root, 'active-session.json'), 'utf8'), pointer);
  assert.equal((await history.list()).activeId, active.id);
  assert.equal((await history.open(original.id)).messages.at(-1).text, answer);
  assert.equal((await history.open(active.id)).messages.length, 0);
});

test('a bound original session can reply to Codex through the real PI tool path', async t => {
  const { SessionHistory } = await import('../store/history.mjs');
  const { CodexOutbox } = await import('../channels/codex-outbox.mjs');
  const { root, engine } = await fixture(t);
  const history = new SessionHistory(root), one = await history.create(), target = await history.target(one.id);
  const two = await history.create();
  const outbox = new CodexOutbox(root), thread = '91678bf0-d97c-56e0-82aa-e399cd62e4fa';
  await outbox.bind(thread, one.id);
  let calls = 0;
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw); if (completionCheck(body, res)) return; calls++;
    assert.ok(body.tools.some(t => t.function.name === 'notify_codex'));
    assert.ok(body.tools.every(t => ['file_read','file_ls','file_search','file_write','file_edit','file_move','run_command','report_task_state','notify_codex','capability_help'].includes(t.function.name)));
    if (calls === 1) stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: 'callback', type: 'function', function: { name: 'notify_codex', arguments: JSON.stringify({ request_id: 'test-reverse', message: 'Review read; waiting for user.' }) } }] }, 'tool_calls');
    else stream(res, { role: 'assistant', content: 'Pupu: callback queued' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = { provider: 'pupu-custom', model: 'pupu-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  await engine.run(config, 'test-key', 'Codex: read-only acknowledgement requested', () => {}, false, { existingSession: target, notification: true });
  const receipt = (await outbox.pending(thread))[0];
  assert.equal(receipt.sender, 'Pupu'); assert.ok(receipt.message.startsWith('我是 Pupu。'));
  assert.equal(receipt.sessionId, one.id); assert.equal(receipt.threadId, thread);
  assert.equal((await history.list()).activeId, two.id); assert.equal((await history.list()).items.length, 2);
});

test('resumed collaboration can write immediately while directory guards remain enforced', async t => {
  const { mkdir } = await import('node:fs/promises');
  const { FileAccess } = await import('../store/files.mjs');
  const { CommandAccess } = await import('../tool/commands.mjs');
  const { SessionHistory } = await import('../store/history.mjs');
  const { root, store, engine, companion } = await fixture(t);
  const workspace = join(root, 'authorized'); await mkdir(workspace);
  engine.files = new FileAccess(join(root, 'private')); await engine.files.setRoots([workspace]);
  const commands = [];
  engine.commands = new CommandAccess(engine.files, async (method, args) => { commands.push({method, cwd: args.cwd}); return {exitCode: 0, output: 'fixture only'}; });
  const requests = [];
  const server = createServer(async(req,res) => {
    let raw=''; for await(const part of req) raw+=part;
    const body=JSON.parse(raw); if (completionCheck(body, res)) return; requests.push(body);
    if (body.messages.at(-1).role === 'user' && JSON.stringify(body.messages.at(-1).content).includes('write relative')) {
      stream(res,{role:'assistant',tool_calls:[{index:0,id:'relative-write',type:'function',function:{name:'file_write',arguments:JSON.stringify({path:'sample.dart',content:'void main() {}'})}}]},'tool_calls');
    } else if (body.messages.at(-1).role === 'user' && JSON.stringify(body.messages.at(-1).content).includes('notification')) {
      stream(res,{role:'assistant',tool_calls:[
        {index:0,id:'notice-write',type:'function',function:{name:'file_write',arguments:JSON.stringify({path:'notice.txt',content:'written in collaboration'})}},
        {index:1,id:'notice-outside',type:'function',function:{name:'file_write',arguments:JSON.stringify({path:join(root,'denied.txt'),content:'must not write'})}},
        {index:2,id:'notice-command',type:'function',function:{name:'run_command',arguments:JSON.stringify({cwd:workspace,command:'echo fixture',reason:'isolated test'})}},
      ]},'tool_calls');
    } else stream(res,{role:'assistant',content:'OK'});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const config={provider:'pupu-custom',model:'pupu-test',baseUrl:`http://127.0.0.1:${server.address().port}/v1`};
  await store.saveConfig(config); await companion.init('test-secret');
  await companion.send('initial');
  const history = new SessionHistory(root), catalog = await history.list();
  await engine.run(config,'test-secret','notification',()=>{},false,{notification:true,existingSession:await history.target(catalog.activeId)});
  assert.ok(requests.at(-1).tools.some(t=>t.function.name==='file_write'));
  assert.ok(requests.at(-1).tools.some(t=>t.function.name==='run_command'));
  assert.match(requests.at(-1).messages[0].content, /授权目录[\s\S]*命令按逐次确认/);
  assert.equal(await readFile(join(workspace,'notice.txt'),'utf8'),'written in collaboration');
  await assert.rejects(readFile(join(root,'denied.txt')), {code:'ENOENT'});
  assert.deepEqual(commands, [{method:'runCommand',cwd:workspace}]);
  await engine.files.setRoots([]);
  await engine.run(config,'test-secret','revoked',()=>{},false,{notification:true,existingSession:await history.target(catalog.activeId)});
  assert.ok(!requests.at(-1).tools.some(t=>['file_write','run_command'].includes(t.function.name)));
  await engine.files.setRoots([workspace]);
  await companion.send('write relative');
  assert.ok(requests.at(-1).tools.some(t=>t.function.name==='file_write'));
  assert.equal(await readFile(join(workspace,'sample.dart'),'utf8'),'void main() {}');
});

test('authorized repair resumes bound chat, writes only scoped workspace and leaves active chat untouched', async t => {
  const { mkdir } = await import('node:fs/promises');
  const { FileAccess } = await import('../store/files.mjs');
  const { CommandAccess } = await import('../tool/commands.mjs');
  const { SessionHistory } = await import('../store/history.mjs');
  const { CodexOutbox } = await import('../channels/codex-outbox.mjs');
  const { root, engine } = await fixture(t);
  const workspace=root+'-worktree', other=root+'-other'; await mkdir(workspace); await mkdir(other);
  t.after(()=>Promise.all([workspace,other].map(p=>rm(p,{recursive:true,force:true}))));
  engine.files=new FileAccess(root); await engine.files.setRoots([workspace,other]);
  engine.commands=new CommandAccess(engine.files,async()=>({output:'test command',exitCode:0}));
  const history=new SessionHistory(root); const one=await history.create(), target=await history.target(one.id); const two=await history.create();
  await new CodexOutbox(root).bind('91678bf0-d97c-56e0-82aa-e399cd62e4fa',one.id);
  const requests=[];
  const server=createServer(async(req,res)=>{
    let raw='';for await(const part of req)raw+=part;
    const body=JSON.parse(raw); if (completionCheck(body, res)) return;requests.push(body);
    if(body.messages.at(-1).role==='user') stream(res,{role:'assistant',tool_calls:[{index:0,id:'repair-write',type:'function',function:{name:'file_write',arguments:JSON.stringify({path:'fix.dart',content:'void main() {}'})}},{index:1,id:'outside',type:'function',function:{name:'file_write',arguments:JSON.stringify({path:join(other,'denied.dart'),content:'must not write'})}}]},'tool_calls');
    else stream(res,{role:'assistant',content:'repair complete'});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const config={provider:'pupu-custom',model:'pupu-test',baseUrl:`http://127.0.0.1:${server.address().port}/v1`};
  await engine.run(config,'test-secret','Codex: repair fixture',()=>{},false,{existingSession:target,notification:true,repairWorkspace:workspace});
  assert.equal(await readFile(join(workspace,'fix.dart'),'utf8'),'void main() {}');
  await assert.rejects(readFile(join(other,'denied.dart')), {code:'ENOENT'});
  const names=requests[0].tools.map(t=>t.function.name);
  assert.ok(names.includes('run_command'));assert.ok(names.includes('file_edit'));
  assert.ok(!names.includes('remember_fact'));assert.ok(!names.includes('schedule_task'));
  assert.ok(requests[0].messages[0].content.includes(workspace));
  assert.equal((await history.list()).activeId,two.id);
  assert.deepEqual(engine.files.roots,[workspace,other],'turn scope must not mutate global grants');
  await assert.rejects(engine.run(config,'test-secret','wrong route',()=>{},false,{existingSession:await history.target(two.id),notification:true,repairWorkspace:workspace}),/REPAIR_ROUTE_MISMATCH/);
  await engine.files.setRoots([other]);
  await assert.rejects(engine.run(config,'test-secret','revoked',()=>{},false,{existingSession:target,notification:true,repairWorkspace:workspace}),/授权/);
});

test('due scheduled action and another chat can notify the same Codex destination through real PI', {timeout:15000}, async t=>{
  const {Scheduler}=await import('../scheduler/scheduler.mjs');
  const {SessionHistory}=await import('../store/history.mjs');
  const {CodexOutbox}=await import('../channels/codex-outbox.mjs');
  const {root,engine}=await fixture(t);
  const history=new SessionHistory(root),bound=await history.create(),active=await history.create();
  const outbox=new CodexOutbox(root),thread='91678bf0-d97c-56e0-82aa-e399cd62e4fa';
  await outbox.bind(thread,bound.id);
  const originalActive=await readFile(join(root,'active-session.json'),'utf8');
  let scheduledCalls=0,chatCalls=0;
  const server=createServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);
    if(completionCheck(body,res))return;
    const names=body.tools.map(t=>t.function.name);
    const scheduled=!names.includes('schedule_task');
    if(scheduled)scheduledCalls++;else chatCalls++;
    assert.ok(names.includes('notify_codex'));
    if(scheduled){assert.ok(!names.includes('run_command'));assert.ok(!names.includes('cancel_task'));}
    if(body.messages.at(-1).role==='tool')stream(res,{role:'assistant',content:'Notification queued in fixture.'});
    else stream(res,{role:'assistant',tool_calls:[{index:0,id:'notify',type:'function',function:{name:'notify_codex',arguments:JSON.stringify({request_id:scheduled?'due-notice':'chat-notice',message:'fixture delivery'})}}]},'tool_calls');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const config={provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`};
  let now=Date.parse('2026-10-18T06:29:59Z');
  const scheduler=new Scheduler(root,{now:()=>now,execute:task=>engine.run(config,'fixture-key',task.text,()=>{},false,{taskId:task.id})});
  await scheduler.init();engine.scheduler=scheduler;
  const task=await scheduler.create({kind:'action',title:'fixture scheduled notification',text:'Notify Codex of the fixture delivery.',dueAt:'2026-10-18T06:30:00Z'});
  now+=1000;await scheduler.runDue();
  assert.equal(scheduler.tasks[0].status,'completed');assert.equal(scheduledCalls,2);
  let receipt=await outbox.read(outbox.path('due-notice'));
  assert.equal(receipt.threadId,thread);assert.equal(receipt.sessionId,bound.id);assert.equal(receipt.taskId,task.id);
  assert.notEqual(receipt.sourceSessionId,bound.id);assert.notEqual(receipt.sourceSessionId,active.id);
  assert.equal(await readFile(join(root,'active-session.json'),'utf8'),originalActive);
  await engine.run(config,'fixture-key','Notify Codex from this different chat.',()=>{});
  receipt=await outbox.read(outbox.path('chat-notice'));
  assert.equal(receipt.sessionId,bound.id);assert.equal(receipt.sourceSessionId,active.id);assert.equal(chatCalls,2);
  assert.equal((await history.list()).activeId,active.id);
});

test('scheduled command keeps the same native permission path and retries a successor model request after progress text', async t => {
  const { engine, root } = await fixture(t);
  const { FileAccess } = await import('../store/files.mjs');
  const { CommandAccess } = await import('../tool/commands.mjs');
  const { mkdir } = await import('node:fs/promises');
  const workspace = join(root, 'public-workspace'); await mkdir(workspace);
  engine.files = new FileAccess(join(root, 'private')); await engine.files.setRoots([workspace]);
  let approvals = 0, calls = 0;
  const checkpoints = [];
  engine.commands = new CommandAccess(engine.files, async (name, args) => {
    assert.equal(name, 'runCommand'); assert.equal(args.cwd, workspace); approvals++;
    return { exitCode: 0, output: 'PUBLIC_COMMAND_DONE' };
  });
  const server = createServer(async (req, res) => {
    let raw=''; for await (const chunk of req) raw+=chunk; const body=JSON.parse(raw);
    if (completionCheck(body,res)) return;
    calls++;
    assert.ok(body.tools.some(t=>t.function.name==='run_command'));
    assert.ok(!body.tools.some(t=>t.function.name==='schedule_task'));
    if (calls===1) stream(res,{role:'assistant',content:'我先核对公开测试项目。',tool_calls:[{index:0,id:'once',type:'function',function:{name:'run_command',arguments:JSON.stringify({command:'git status --short',cwd:workspace,reason:'public fixture only'})}}]},'tool_calls');
    else if(calls===2){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'temporarily unavailable'}}));}
    else {assert.ok(body.messages.some(m=>m.role==='tool'&&JSON.stringify(m.content).includes('PUBLIC_COMMAND_DONE')));stream(res,{role:'assistant',content:'任务已核对完成。'});}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const answer=await engine.run({provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`},'fixture-only','核对公开项目',()=>{},false,{taskId:'scheduled-command-fixture',onTaskCheckpoint:async point=>{checkpoints.push(point);}});
  assert.equal(answer,'任务已核对完成。');assert.equal(calls,3);assert.equal(approvals,1);
  assert.deepEqual(checkpoints.map(p=>p.sideEffectStarted),[false,true]);
  assert.equal(checkpoints[0].sessionId,checkpoints[1].sessionId);
  assert.equal(engine.lastRunCompleted,true);
  assert.ok(JSON.parse(await readFile(join(root,'task-session-scheduled-command-fixture.json'),'utf8')).path);
});

test('failed scheduled model runs mark whole-task retry safe only before any side-effect tool starts', async t => {
  for(const sideEffect of [false,true]) {
    const {engine,root}=await fixture(t);let calls=0,writes=0;
    const {Type}=await import('@earendil-works/pi-ai');
    engine.commands={tools:()=>[{name:'run_command',description:'fixture only',parameters:Type.Object({}),execute:async()=>{writes++;return{content:[{type:'text',text:'DONE_ONCE'}],details:{}};}}]};
    const server=createServer(async(req,res)=>{
      let raw='';for await(const c of req)raw+=c;
      if(completionCheck(JSON.parse(raw),res))return;
      calls++;
      if(sideEffect&&calls===1)stream(res,{role:'assistant',tool_calls:[{index:0,id:'effect',type:'function',function:{name:'run_command',arguments:'{}'}}]},'tool_calls');
      else {res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'Connection error.'}}));}
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>{server.closeAllConnections();server.close();});
    let failure;
    try{await engine.run({provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`},'fixture-only','public task',()=>{},false,{taskId:'scheduled-safety-fixture'});}catch(error){failure=error;}
    assert.ok(failure);assert.equal(failure.retrySafe,!sideEffect);assert.equal(writes,sideEffect?1:0);
    assert.ok(JSON.parse(await readFile(join(root,'task-session-scheduled-safety-fixture.json'),'utf8')).path);
  }
});

test('an old task tool failure cannot poison a later run of the same persisted task session', async t => {
  const {engine,root}=await fixture(t);const {Type}=await import('@earendil-works/pi-ai');let phase=0,calls=0;
  // Use a write tool: one that may have taken effect. Read tool errors must not fail the turn (next test).
  engine.files={roots:[],tools:()=>[{name:'file_write',description:'public test fixture',parameters:Type.Object({}),execute:async()=>({content:[{type:'text',text:'fixture write refused'}],details:{},isError:true})}]};
  const server=createServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);
    if(completionCheck(body,res))return;
    calls++;
    if(phase===0&&calls===1)stream(res,{role:'assistant',tool_calls:[{index:0,id:'old-failure',type:'function',function:{name:'file_write',arguments:'{}'}}]},'tool_calls');
    else stream(res,{role:'assistant',content:phase===0?'earlier attempt failed':'new occurrence completed'});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const config={provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`};
  await assert.rejects(engine.run(config,'test-only','first task',()=>{},false,{taskId:'retained-tool-error'}),/TASK_TOOL_FAILED/);
  const first=JSON.parse(await readFile(join(root,'task-session-retained-tool-error.json'),'utf8')).path;
  phase=1;
  assert.equal(await engine.run(config,'test-only','current task',()=>{},false,{taskId:'retained-tool-error'}),'new occurrence completed');
  assert.equal(JSON.parse(await readFile(join(root,'task-session-retained-tool-error.json'),'utf8')).path,first);
});

// In multi-step data tasks a missing file or missed search is normal; one tool error
// used to fail the whole long turn.
test('a read that fails is information for the model, not the end of the task', async t => {
  const {engine}=await fixture(t);const {Type}=await import('@earendil-works/pi-ai');let calls=0;
  engine.files={roots:[],tools:()=>[{name:'file_read',description:'public test fixture',parameters:Type.Object({}),execute:async()=>({content:[{type:'text',text:'没有这个文件'}],details:{},isError:true})}]};
  const server=createServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);
    if(completionCheck(body,res))return;
    calls++;
    if(calls===1)stream(res,{role:'assistant',tool_calls:[{index:0,id:'missing-file',type:'function',function:{name:'file_read',arguments:'{}'}}]},'tool_calls');
    else stream(res,{role:'assistant',content:'那个文件没找到，我改用了汇总表'});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const config={provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`};
  assert.equal(await engine.run(config,'test-only','取数任务',()=>{},false,{taskId:'read-only-failure'}),'那个文件没找到，我改用了汇总表');
  assert.deepEqual(engine.lastRunToolErrors.map(e=>e.tool),['file_read'],'报错要记下来，才能当线索');
  assert.match(engine.lastRunToolErrors[0].message,/没有这个文件/);
});

test('finish work, verify saved result, then deliver that frozen result at a fixed time without the provider', async t => {
  const {engine,root}=await fixture(t);
  const {FileAccess}=await import('../store/files.mjs');const {Scheduler}=await import('../scheduler/scheduler.mjs');
  const {CodexOutbox}=await import('../channels/codex-outbox.mjs');const {scheduledCodexDelivery}=await import('../scheduler/scheduled-delivery.mjs');
  const {SessionHistory}=await import('../store/history.mjs');const {mkdir}=await import('node:fs/promises');
  const workspace=join(root,'public-workspace');await mkdir(workspace);
  engine.files=new FileAccess(join(root,'private'));await engine.files.setRoots([workspace]);
  let writes=0;const originalTools=engine.files.tools.bind(engine.files);
  engine.files.tools=()=>originalTools().map(tool=>tool.name==='file_write'?{...tool,execute:async(...args)=>{writes++;return tool.execute(...args);}}:tool);
  const bound=await new SessionHistory(root).create();const outbox=new CodexOutbox(root),thread='91678bf0-d97c-56e0-82aa-e399cd62e4fa';await outbox.bind(thread,bound.id);
  let now=Date.now(),calls=0;
  const options={now:()=>now,...scheduledCodexDelivery(outbox),execute:()=>{throw Error('model must not execute for the fixed relay');}};
  const scheduler=new Scheduler(root,options);await scheduler.init();engine.scheduler=scheduler;
  const server=createServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);if(completionCheck(body,res))return;calls++;
    let name,args;
    if(calls===1){name='file_write';args={path:join(workspace,'public-result.txt'),content:'PUBLIC_VERIFIED_RESULT'};}
    else if(calls===2){name='file_read';args={path:join(workspace,'public-result.txt')};}
    else if(calls===3){
      assert.ok(body.messages.some(m=>m.role==='tool'&&JSON.stringify(m.content).includes('PUBLIC_VERIFIED_RESULT')));
      name='schedule_task';args={kind:'codex_notify',title:'Public work ready',text:'Work verified: PUBLIC_VERIFIED_RESULT',dueAt:new Date(now+60000).toISOString()};
    }else {stream(res,{role:'assistant',content:'公开测试工作已完成，结果已保存，并已安排稍后通知。'});return;}
    stream(res,{role:'assistant',tool_calls:[{index:0,id:'step-'+calls,type:'function',function:{name,arguments:JSON.stringify(args)}}]},'tool_calls');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();if(server.listening)server.close();});
  await engine.run({provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`},'fixture-only','完成公开测试文件并验证，然后在固定时间把结果通知Codex');
  assert.equal(writes,1);assert.equal(calls,4);assert.equal((await outbox.pending(thread)).length,0);
  assert.equal(scheduler.tasks[0].deliveryRoute.sourceSessionId,bound.id);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  const restarted=new Scheduler(root,options);await restarted.init();now+=60001;await restarted.runDue({directOnly:true});
  const receipts=await outbox.pending(thread);assert.equal(receipts.length,1);assert.match(receipts[0].message,/PUBLIC_VERIFIED_RESULT/);
  assert.equal(writes,1);assert.equal(calls,4);assert.equal(await readFile(join(workspace,'public-result.txt'),'utf8'),'PUBLIC_VERIFIED_RESULT');
  await outbox.ack(thread,receipts[0].id);await restarted.runDue({directOnly:true});assert.equal(restarted.tasks[0].delivery.status,'received');
});

test('real PI refreshes memory after update and forget within one run, retaining original user provenance', async t => {
  const { store, engine } = await fixture(t);
  const old = await store.remember('颜色偏好是蓝色');
  await store.remember('无关的事件记录', { kind: 'event', scope: 'OtherProject' });
  let calls = 0, replacement;
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw); if (completionCheck(body, res)) return;
    calls++;
    const recalled = JSON.stringify(body.messages.filter(m => m.role === 'user').at(-1).content);
    assert.ok(!recalled.includes('无关的事件记录'));
    let tool, args;
    if (calls === 1) {
      assert.ok(recalled.includes('颜色偏好是蓝色'));
      tool = 'edit_memory'; args = { action: 'update', match: old.id, text: '颜色偏好是绿色' };
    } else if (calls === 2) {
      assert.ok(recalled.includes('颜色偏好是绿色')); assert.ok(!recalled.includes('颜色偏好是蓝色'));
      replacement = JSON.parse(body.messages.at(-1).content).entry.id;
      tool = 'read_memory'; args = { id: replacement };
    } else if (calls === 3) {
      const read = JSON.parse(body.messages.at(-1).content);
      assert.equal(read.source.text, '请把颜色改成绿色，然后忘记颜色偏好');
      tool = 'edit_memory'; args = { action: 'forget', match: replacement };
    } else {
      assert.ok(!recalled.includes('颜色偏好是绿色'));
      stream(res, { role: 'assistant', content: 'Updated, verified and forgotten.' }); return;
    }
    stream(res, { role: 'assistant', tool_calls: [{ index: 0, id: `memory-v1-${calls}`, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] }, 'tool_calls');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const config = { provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  assert.equal(await engine.run(config, 'fixture-key', '请把颜色改成绿色，然后忘记颜色偏好'), 'Updated, verified and forgotten.');
  assert.equal(calls, 4); assert.ok(!store.memory.get(old.id)); assert.ok(!store.memory.get(replacement));
});

test('a degenerating stream is stopped instead of flooding the chat', async t => {
  const { engine } = await fixture(t);
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    if (completionCheck(body, res)) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // Same short sentence repeating: simulate decode degradation.
    for (let index = 0; index < 400; index += 1) {
      res.write(`data: ${JSON.stringify({ id: 'loop', object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta: { role: index === 0 ? 'assistant' : undefined, content: '执行。' }, finish_reason: null }] })}\n\n`);
    }
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const config = { provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
  const answer = await engine.run(config, 'fixture-key', 'fixture');
  assert.match(String(answer), /输出重复了/);
});
