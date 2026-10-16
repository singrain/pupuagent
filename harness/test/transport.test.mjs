import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppStore } from '../store.mjs';
import { SessionHistory } from '../history.mjs';

test('history and heartbeat remain responsive while a model turn is waiting', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-transport-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let entered; const requested = new Promise(resolve => { entered = resolve; });
  let release; const gate = new Promise(resolve => { release = resolve; });
  const server = createServer(async (req, res) => {
    for await (const _part of req) {} entered(); await gate;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'pupu-test', choices: [{ index: 0, delta: { role: 'assistant', content: 'Done' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { release(); server.closeAllConnections(); server.close(); });
  const store = new AppStore(root); await store.init();
  await store.saveConfig({ provider: 'pupu-custom', model: 'pupu-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
  await new SessionHistory(root).create();
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill()); child.stderr.resume();
  const readers = createInterface({ input: child.stdout });
  const messages = [], waiting = new Map();
  readers.on('line', line => { const message = JSON.parse(line); messages.push(message); const key = message.heartbeat ? 'heartbeat' : message.result || message.error ? message.id : null; if (waiting.has(key)) { waiting.get(key)(message); waiting.delete(key); } });
  const receive = key => {
    const prior = messages.find(message => key === 'heartbeat' ? message.heartbeat : message.id === key && (message.result || message.error));
    if (prior) return Promise.resolve(prior);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout ${key}`)), 10000);
      waiting.set(key, message => { clearTimeout(timer); resolve(message); });
    });
  };
  child.stdin.write(JSON.stringify({ id: 1, method: 'init', apiKey: 'test-secret', roots: [] }) + '\n');
  await receive(1);
  child.stdin.write(JSON.stringify({ id: 2, method: 'send', message: 'long fixture request' }) + '\n');
  await requested;
  child.stdin.write(JSON.stringify({ id: 3, method: 'list_sessions' }) + '\n');
  const history = await receive(3);
  assert.equal(history.result.items.length, 1);
  assert.ok(!messages.some(message => message.id === 2 && message.result));
  child.stdin.write(JSON.stringify({ id: 4, method: 'open_session', sessionId: history.result.items[0].id, activate: false }) + '\n');
  assert.ok((await receive(4)).result.messages.some(message => message.text === 'long fixture request'));
  await receive('heartbeat');
  assert.ok(!messages.some(message => message.id === 2 && message.result));
  release(); assert.equal((await receive(2)).result.text, 'Done');
});
