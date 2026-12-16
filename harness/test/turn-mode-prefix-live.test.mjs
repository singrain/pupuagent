import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

// The phone and WeChat have no mode switch; a leading #plan is the entry. Real harness:
// prefix recognised (tools narrowed), not in the text sent to the model.

test('a #计划 prefix on a remote turn becomes a real plan turn', { timeout: 30000 }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'pupu-mode-prefix-'));
  const root = join(base, 'app'), project = join(base, 'fixture-project');
  await mkdir(root); await mkdir(project);

  const seen = [];
  const provider = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const textOf = content => typeof content === 'string' ? content
      : (Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n') : JSON.stringify(content));
    seen.push({
      tools: (body.tools || []).map(tool => tool.function.name),
      users: body.messages.filter(m => m.role === 'user').map(m => textOf(m.content)),
    });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '计划看过了。' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  await writeFile(join(root, 'model.json'), JSON.stringify({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${provider.address().port}/v1` }));

  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PUPU_REMOTE_PORT: '0' } });
  t.after(async () => {
    child.kill(); provider.closeAllConnections(); provider.close();
    await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve));
    await rm(base, { recursive: true, force: true });
  });

  let sequence = 0, stderr = '';
  const waiting = new Map();
  const remoteTurns = [];
  child.stderr.on('data', chunk => { stderr += chunk; });
  const send = request => child.stdin.write(JSON.stringify(request) + '\n');
  const rpc = (method, args = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => reject(Error('RPC_TIMEOUT ' + method + stderr.slice(-500))), 10000);
    waiting.set(id, event => { clearTimeout(timer); event.error ? reject(Error(event.error)) : resolve(event.result); });
    send({ id, method, ...args });
  });
  createInterface({ input: child.stdout }).on('line', line => {
    const event = JSON.parse(line);
    if (event.remoteTurn) remoteTurns.push(event.remoteTurn);
    if (!event.hostId && waiting.has(event.id)) { const done = waiting.get(event.id); waiting.delete(event.id); done(event); }
  });

  await rpc('init', { apiKey: 'fixture-only', roots: [project] });
  const session = await rpc('new_session');
  const settings = await rpc('remote_control', { action: 'enable' });

  let cookie = '', csrf = '';
  const api = async (path, body) => {
    const response = await fetch(settings.localURL + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Cookie: cookie, ...(body ? { Origin: settings.localURL, 'Content-Type': 'application/json', 'X-Pupu-CSRF': csrf } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (path === 'pair') cookie = response.headers.get('set-cookie')?.split(';')[0] || '';
    if (response.status >= 300) throw Error(`${path} -> ${response.status} ${await response.text()}`);
    return response.json();
  };
  csrf = (await api('pair', { code: settings.code })).csrf;

  await api('send', { requestId: 'plan_prefix_fixture_01', sessionId: session.id, message: '#计划 帮我看看这个方案要改哪里' });
  let state;
  for (let i = 0; i < 200; i++) { state = await api('state'); if (!state.active.length) break; await delay(30); }
  assert.equal(state.active.length, 0);
  assert.equal(seen.length, 1, '计划只该跑一轮');

  // Prefix recognised: read-only tool set this turn.
  const tools = seen[0].tools;
  assert.equal(tools.includes('run_command'), false, 'plan turn must not carry run_command');
  assert.equal(tools.includes('file_read'), true);
  assert.ok(tools.length < 20, `plan tool table should be narrow, got ${tools.length}`);

  // Prefix not in the body: the model sees the sentence without it.
  assert.ok(seen[0].users.some(text => text.includes('帮我看看这个方案要改哪里')));
  assert.equal(seen[0].users.some(text => text.includes('#计划')), false, 'the marker must not reach the model');

  // The phone sees the clean sentence too.
  assert.equal(remoteTurns[0].phase, 'start');
  assert.equal(remoteTurns[0].text, '帮我看看这个方案要改哪里');
  assert.equal(remoteTurns.at(-1).phase, 'done');
});
