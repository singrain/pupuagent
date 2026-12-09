import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

test('real shared server: mobile session, private native prompt round trip, continuation and shared history', { timeout: 20000 }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'pupu-remote-server-'));
  const root = join(base, 'app'), project = join(base, 'fixture-project'); await mkdir(root); await mkdir(project);
  await writeFile(join(root, 'tasks.json'), JSON.stringify({ tasks: [{ id: 'fixture-task', kind: 'reminder', title: 'Future fixture', text: 'fixture only', dueAt: '2099-01-01T00:00:00Z', status: 'pending', checkpoint: { private: true } }], events: [] }));
  let requests = 0, firstSystem;
  const provider = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests++;
    const system = body.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
    // Runtime facts moved to the tail of the user turn so the request prefix stays cacheable;
    // what matters is that the model still receives them, not which role carries them.
    const textOf = content => typeof content === 'string' ? content
      : (Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n') : JSON.stringify(content));
    const everything = body.messages.map(m => textOf(m.content)).join('\n');
    const audit = body.tools?.length === 1 && body.tools[0].function.name === 'report_task_state';
    if (!audit) {
      assert.match(everything, /"transport":"paired-web"/);
      assert.match(everything, /native-host-via-paired-web/);
      assert.match(everything, /不能说网页确认不算授权/);
      // The system prompt is the request prefix. DeepSeek's cache is decided by the first token
      // that differs, so anything volatile in here — a clock reading, a per-message memory recall —
      // re-bills the whole conversation at miss price on every call. Identity across requests is
      // therefore the property under test, not a nicety.
      if (firstSystem === undefined) firstSystem = system;
      else assert.equal(system, firstSystem, 'system prompt changed between requests');
    }
    const hasCommand = body.messages.some(m => m.role === 'tool');
    const delta = audit ? { role: 'assistant', tool_calls: [{ index: 0, id: 'completion', type: 'function', function: { name: 'report_task_state', arguments: JSON.stringify({ state: 'completed', reason: 'fixture finished' }) } }] }
      : hasCommand ? { role: 'assistant', content: 'Remote fixture complete.' }
      : { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture-command', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'printf remote-fixture', reason: 'isolated fixture only', cwd: project }) } }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  await writeFile(join(root, 'model.json'), JSON.stringify({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${provider.address().port}/v1` }));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PUPU_REMOTE_PORT: '0' } });
  t.after(async () => { child.kill(); provider.closeAllConnections(); provider.close(); await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve)); await rm(base, { recursive: true, force: true }); });
  let sequence = 0, commands = 0, nativeContext;
  const remoteTurns = [];
  const waiting = new Map(); let stderr = ''; child.stderr.on('data', b => stderr += b);
  const send = request => child.stdin.write(JSON.stringify(request) + '\n');
  const rpc = (method, args = {}) => new Promise((resolve, reject) => { const id = ++sequence; const timer = setTimeout(() => reject(Error('RPC_TIMEOUT ' + method + stderr.slice(-500))), 10000); waiting.set(id, event => { clearTimeout(timer); event.error ? reject(Error(event.error)) : resolve(event.result); }); send({ id, method, ...args }); });
  createInterface({ input: child.stdout }).on('line', async line => {
    const event = JSON.parse(line);
    if (event.remoteTurn) remoteTurns.push(event.remoteTurn);
    if (event.hostId) {
      if (event.method === 'fileOp') send({ hostId: event.hostId, value: event.args.op === 'stat' ? { directory: true } : event.args.path });
      else if (event.method === 'runCommand') {
        nativeContext = event.args._remoteContext; assert.ok(nativeContext);
        const decision = await rpc('remote_approval', { payload: { context: nativeContext, title: 'Run fixture command?', detail: event.args.command } });
        if (decision.approved) commands++;
        send({ hostId: event.hostId, value: decision.approved ? { exitCode: 0, output: 'remote-fixture' } : { cancelled: true } });
      } else send({ hostId: event.hostId, value: true });
    } else if (waiting.has(event.id)) { const done = waiting.get(event.id); waiting.delete(event.id); done(event); }
  });
  await rpc('init', { apiKey: 'fixture-only', roots: [project] });
  const session = await rpc('new_session');
  const settings = await rpc('remote_control', { action: 'enable' });
  let cookie = '', csrf = '';
  const api = async (path, body) => {
    const response = await fetch(settings.localURL + '/api/' + path, { method: body ? 'POST' : 'GET', headers: { Cookie: cookie, ...(body ? { Origin: settings.localURL, 'Content-Type': 'application/json', 'X-Pupu-CSRF': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (path === 'pair') cookie = response.headers.get('set-cookie').split(';')[0];
    assert.equal(response.status < 300, true); return response.json();
  };
  csrf = (await api('pair', { code: settings.code })).csrf;
  const catalog = await api('abilities', { action: 'list' });
  // 内置能力数量：加一个 MCP 管理就要跟着改，这里显式写死是为了让新增能力被注意到。
  assert.equal(catalog.items.length, 8);
  assert.ok(catalog.items.every(item => item.enabled));
  const closed = await api('abilities', { action: 'set', abilityId: 'network', enabled: false, revision: catalog.revision, confirmImpact: true });
  assert.equal(closed.items.find(item => item.id === 'network').enabled, false);
  assert.equal((await rpc('ability_control', { action: 'list' })).revision, closed.revision);
  await rpc('ability_control', { action: 'set', abilityId: 'network', enabled: true, revision: closed.revision });
  await api('send', { requestId: 'integrated_request_01', sessionId: session.id, message: 'Run the fixture command once.' });
  let approval;
  for (let i = 0; i < 100 && !approval; i++) { approval = (await api('state')).approvals[0]; if (!approval) await delay(30); }
  assert.ok(approval); assert.equal(approval.detail, 'printf remote-fixture'); assert.equal(approval.context, undefined);
  // The model is blocked on a real native host approval; read-only task queries
  // must still return now, with neither activity:false nor a queued model request.
  const beforeTasks = await readFile(join(root, 'tasks.json'), 'utf8');
  const page = await rpc('list_tasks');
  assert.equal(page.tasks[0].id, 'fixture-task'); assert.equal(page.tasks[0].checkpoint, undefined);
  assert.equal(page.nextOffset, null); assert.equal(page.scope, 'current');
  assert.equal(await readFile(join(root, 'tasks.json'), 'utf8'), beforeTasks);
  await assert.rejects(rpc('list_tasks', { limit: 101 }), /INVALID_TASK_PAGE/);
  assert.equal(commands, 0);
  const liveAbilities = await rpc('ability_control', { action: 'list' });
  await assert.rejects(rpc('ability_control', { action: 'set', abilityId: 'commands', enabled: false, revision: liveAbilities.revision, confirmImpact: true }), /ABILITY_BUSY/);
  await api('approval', { id: approval.id, approved: true });
  let state;
  for (let i = 0; i < 100; i++) { state = await api('state'); if (!state.active.length) break; await delay(30); }
  assert.equal(remoteTurns[0].phase, 'start'); assert.equal(remoteTurns[0].text, 'Run the fixture command once.');
  assert.equal(remoteTurns.at(-1).phase, 'done'); assert.equal(remoteTurns.at(-1).text, 'Remote fixture complete.');
  assert.ok(remoteTurns.some(t => t.phase === 'message'));
  assert.ok(remoteTurns.every(t => t.sessionId === session.id));
  assert.equal(state.active.length, 0); assert.equal(commands, 1); assert.ok(requests >= 2);
  const history = await rpc('open_session', { sessionId: session.id, activate: false });
  assert.ok(history.messages.some(m => m.text === 'Run the fixture command once.'));
  assert.ok(history.messages.some(m => m.text === 'Remote fixture complete.'));
  assert.equal(JSON.stringify(state).includes(nativeContext), false);
  assert.equal(JSON.stringify(state).includes('fixture-only'), false);
  await api('send', { requestId: 'integrated_request_01', sessionId: session.id, message: 'Run the fixture command once.' });
  assert.equal(commands, 1);
});
