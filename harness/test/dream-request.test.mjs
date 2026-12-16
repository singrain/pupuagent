import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AppStore } from '../store.mjs';
import { PiEngine, opencodeSessionHeaders } from '../agent/pi-engine.mjs';

/// A minimal chat.completions SSE: like a real model, one chunk to finish.
const chunk = text => `data: ${JSON.stringify({
  id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'deepseek-v4.1-flash',
  choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
})}\n\ndata: [DONE]\n\n`;

async function serve(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { port: server.address().port };
}

async function freshEngine(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-dream-request-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AppStore(root); await store.init();
  const engine = new PiEngine(store); await engine.init();
  return engine;
}

const OPENCODE_CONFIG = {
  provider: 'pupu-custom', model: 'deepseek-v4.1-flash',
  baseUrl: 'https://opencode.ai/inference/go/openai/v1', api: 'openai-completions',
};

// Dream used runtime.completeSimple directly without x-opencode-session;
// opencode 400 MissingSessionID, swallowed -> three days without a dream.
test('OpenCode 网关要求 x-opencode-session，普通地址不加，显式给了的不覆盖', () => {
  const withHeader = opencodeSessionHeaders(OPENCODE_CONFIG, 'sid-1', { Authorization: 'Bearer k' });
  assert.equal(withHeader['x-opencode-session'], 'sid-1');
  assert.equal(withHeader['x-opencode-client'], 'pi');
  assert.equal(withHeader.Authorization, 'Bearer k');

  const plain = opencodeSessionHeaders({ provider: 'pupu-custom', baseUrl: 'https://relay.example/v1' }, 'sid-1', { Authorization: 'Bearer k' });
  assert.deepEqual(plain, { Authorization: 'Bearer k' });

  const byProvider = opencodeSessionHeaders({ provider: 'opencode-go', baseUrl: 'https://x.example/v1' }, 'sid-2', {});
  assert.equal(byProvider['x-opencode-session'], 'sid-2');

  const explicit = opencodeSessionHeaders(OPENCODE_CONFIG, 'sid-1', { 'X-OpenCode-Session': 'mine', 'x-opencode-client': 'custom' });
  assert.equal(explicit['X-OpenCode-Session'], 'mine');
  assert.equal(explicit['x-opencode-session'], undefined);
  assert.equal(explicit['x-opencode-client'], 'custom');

  assert.deepEqual(opencodeSessionHeaders(OPENCODE_CONFIG, '', {}), {});
});

test('completeText 发给 opencode 的请求带上会话头，正常取回文本', async t => {
  const seen = [];
  const { port } = await serve(t, async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    seen.push({ url: req.url, headers: req.headers, body: JSON.parse(raw) });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(chunk('昨天我们把空间修好了。'));
  });
  const engine = await freshEngine(t);
  // Config is still opencode.ai (header rule sees it), only the exit is a local fake gateway.
  const realModel = engine.model.bind(engine);
  engine.model = async (...args) => ({ ...(await realModel(...args)), baseUrl: `http://127.0.0.1:${port}/v1` });

  const reply = await engine.completeText(OPENCODE_CONFIG, 'sk-test', '写一段昨天的回顾', { signal: AbortSignal.timeout(10000) });
  assert.equal(reply.text, '昨天我们把空间修好了。');
  assert.equal(reply.stopReason, 'stop');
  assert.equal(seen.length, 1);
  assert.ok(seen[0].headers['x-opencode-session'], '缺了这个头 opencode 网关会 400');
  assert.equal(seen[0].headers['x-opencode-client'], 'pi');
  assert.ok(String(seen[0].headers.authorization || '').includes('sk-test'));
  assert.equal(reply.model.provider, 'pupu-custom');
});

test('普通自定义地址不加 OpenCode 头，认证头原样保留', async t => {
  const seen = [];
  const { port } = await serve(t, async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    seen.push({ headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(chunk('好'));
  });
  const engine = await freshEngine(t);
  const config = { provider: 'pupu-custom', model: 'deepseek-v4.1-flash', baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions' };
  const reply = await engine.completeText(config, 'sk-test', '你好', { signal: AbortSignal.timeout(10000) });
  assert.equal(reply.text, '好');
  assert.equal(seen[0].headers['x-opencode-session'], undefined);
  assert.ok(String(seen[0].headers.authorization || '').includes('sk-test'));
});

test('网关拒绝时 completeText 返回 error 而不是抛，调用方能看到原因', async t => {
  const { port } = await serve(t, async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ type: 'MissingSessionID', message: 'Request is missing x-opencode-session' }));
  });
  const engine = await freshEngine(t);
  const config = { provider: 'pupu-custom', model: 'deepseek-v4.1-flash', baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions' };
  const reply = await engine.completeText(config, 'sk-test', '你好', { signal: AbortSignal.timeout(10000) });
  assert.equal(reply.stopReason, 'error');
  assert.equal(reply.text, '');
  assert.ok(String(reply.errorMessage).includes('MissingSessionID'));
});
