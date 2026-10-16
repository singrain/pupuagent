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
  const { CallbackInbox } = await import('../callbacks.mjs');
  const inbox = new CallbackInbox(root, { resolveSession: id => new SessionHistory(root).target(id) });
  await inbox.enqueue({ id: 'while-busy', sessionId: history.result.items[0].id, message: 'Codex: review complete' });
  assert.equal((await inbox.status('while-busy')).status, 'queued', 'busy foreground turn keeps callback queued');
  release(); assert.equal((await receive(2)).result.text, 'Done');
  const { setTimeout: delay } = await import('node:timers/promises');
  const deadline = Date.now() + 10000;
  while ((await inbox.status('while-busy')).status !== 'completed' && Date.now() < deadline) await delay(50);
  assert.equal((await inbox.status('while-busy')).status, 'completed');
});

test('command-line notification is consumed by the running server in the specified existing session', async t => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { readFile } = await import('node:fs/promises');
  const { setTimeout: delay } = await import('node:timers/promises');
  const { CallbackInbox } = await import('../callbacks.mjs');
  const root = await mkdtemp(join(tmpdir(), 'pupu-callback-server-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bodies = [];
  const mock = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    bodies.push(JSON.parse(raw));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'pupu-test', choices: [{ index: 0, delta: { role: 'assistant', content: 'ACK Codex' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  t.after(() => { mock.closeAllConnections(); mock.close(); });
  const store = new AppStore(root); await store.init();
  await store.saveConfig({ provider: 'pupu-custom', model: 'pupu-test', baseUrl: `http://127.0.0.1:${mock.address().port}/v1` });
  const history = new SessionHistory(root), one = await history.create(), two = await history.create();
  const before = await readFile(join(root, 'active-session.json'), 'utf8');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill()); child.stderr.resume();
  const input = createInterface({ input: child.stdout });
  const initialized = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('init timeout')), 10000);
    input.on('line', line => { const event = JSON.parse(line); if (event.id === 1) { clearTimeout(timeout); resolve(event); } });
  });
  child.stdin.write(JSON.stringify({ id: 1, method: 'init', apiKey: 'test-only-secret', roots: [] }) + '\n');
  await initialized;
  const messagePath = join(root, 'message.txt');
  await (await import('node:fs/promises')).writeFile(messagePath, 'Review by Codex. Please acknowledge.');
  const cli = fileURLToPath(new URL('../../scripts/pupu-cli.mjs', import.meta.url));
  const runCLI = (...args) => promisify(execFile)(process.execPath, [cli, ...args, '--data-root', root]);
  const receipt = JSON.parse((await runCLI('notify', '--session', one.id, '--message-file', messagePath, '--request-id', 'fixed-review')).stdout);
  assert.equal(receipt.sessionId, one.id); assert.equal(receipt.sender, 'Codex');
  const inbox = new CallbackInbox(root);
  const deadline = Date.now() + 10000;
  let result;
  while (Date.now() < deadline) {
    result = await inbox.status(receipt.id);
    if (['completed', 'failed', 'interrupted'].includes(result.status)) break;
    await delay(50);
  }
  assert.equal(result.status, 'completed'); assert.equal(result.response, 'ACK Codex');
  assert.ok(JSON.stringify(bodies[0].messages).includes('发送者：Codex'));
  assert.equal(await readFile(join(root, 'active-session.json'), 'utf8'), before);
  assert.equal((await history.list()).activeId, two.id);
  assert.equal((await history.list()).items.length, 2);
  assert.ok((await history.open(one.id)).messages.some(m => m.text === 'ACK Codex'));
  assert.equal((await history.open(two.id)).messages.length, 0);
  await runCLI('notify', '--session', one.id, '--message-file', messagePath, '--request-id', 'fixed-review');
  await delay(1200); assert.equal(bodies.length, 1);
  await assert.rejects(runCLI('notify', '--session', 'unknown', '--message-file', messagePath));
  assert.equal((await history.list()).items.length, 2);
});
