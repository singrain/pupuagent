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
  await writeFile(join(project, 'pupu.json'),JSON.stringify({tasks:['fixture-task']}));
  await writeFile(join(project, 'index.html'), '<h1>Quarterly report</h1><script>const KEY="stats";localStorage.getItem(KEY);privateScript()</script><table><tr><td>17</td></tr></table>');
  let requests = 0, firstSystem, receivedDocument = false;
  const provider = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests++;
    const system = body.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
    // Runtime facts moved to the tail of the user turn so the request prefix stays cacheable;
    // what matters is that the model still receives them, not which role carries them.
    const textOf = content => typeof content === 'string' ? content
      : (Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n') : JSON.stringify(content));
    const everything = body.messages.map(m => textOf(m.content)).join('\n');
    if (everything.includes('IMPORTANT_BODY') && everything.includes('table data') && everything.includes('候选公司')) receivedDocument = true;
    assert.ok(!everything.includes('forged extraction'));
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
      : { role: 'assistant', tool_calls: [
        { index: 0, id: 'fixture-plan', type: 'function', function: { name: 'update_plan', arguments: JSON.stringify({ plan: [{ step: 'check fixture', status: 'completed' }] }) } },
        { index: 1, id: 'fixture-command', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'printf remote-fixture', reason: 'isolated fixture only', cwd: project }) } }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  await writeFile(join(root, 'model.json'), JSON.stringify({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${provider.address().port}/v1` }));
  const { AppStore } = await import('../store.mjs');
  const store = new AppStore(root);
  await store.init();
  await store.remember('paired memory fixture');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PUPU_REMOTE_PORT: '0' } });
  t.after(async () => { child.kill(); provider.closeAllConnections(); provider.close(); await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve)); await rm(base, { recursive: true, force: true }); });
  let sequence = 0, commands = 0, nativeContext;
  const remoteTurns = [];
  const waiting = new Map(); let stderr = ''; child.stderr.on('data', b => stderr += b);
  const send = request => child.stdin.write(JSON.stringify(request) + '\n');
  const rpc = (method, args = {}) => new Promise((resolve, reject) => { const id = ++sequence; const timer = setTimeout(() => reject(Error('RPC_TIMEOUT ' + method + stderr.slice(-500))), 10000); waiting.set(id, event => { clearTimeout(timer); event.error ? reject(Error(event.error)) : resolve(event.result); }); send({ ...args, id, method }); });
  createInterface({ input: child.stdout }).on('line', async line => {
    const event = JSON.parse(line);
    if (event.remoteTurn) remoteTurns.push(event.remoteTurn);
    if (event.hostId) {
      if (event.method === 'remoteSpaceStorage') {
        assert.ok(event.args._remoteContext);
        assert.deepEqual(event.args.keys, ['stats']);
        if (event.args.storage) {
          assert.deepEqual(event.args.previous,[['stats','42']]);
          assert.deepEqual(event.args.storage,[['stats','43']]);
          send({hostId:event.hostId,value:true});
        } else send({ hostId: event.hostId, value: [['stats', '42'], ['other', 'unrelated']] });
      } else if (event.method === 'remoteSpaceSnapshot') {
        assert.ok(event.args._remoteContext);
        send({ hostId: event.hostId, value: 'jpeg-fixture' });
      } else if (event.method === 'fileOp') send({ hostId: event.hostId, value: event.args.op === 'stat' ? { directory: true } : event.args.path });
      else if (event.method === 'runCommand') {
        nativeContext = event.args._remoteContext; assert.ok(nativeContext);
        const decision = await rpc('remote_approval', { payload: { context: nativeContext, title: 'Run fixture command?', detail: event.args.command } });
        if (decision.approved) commands++;
        send({ hostId: event.hostId, value: decision.approved ? { exitCode: 0, output: 'remote-fixture' } : { cancelled: true } });
      } else send({ hostId: event.hostId, value: true });
    } else if (waiting.has(event.id)) { const done = waiting.get(event.id); waiting.delete(event.id); done(event); }
  });
  await rpc('init', { apiKey: 'fixture-only', roots: [project] });
  const primary = await rpc('new_session');
  const session = await rpc('new_session');
  const settings = await rpc('remote_control', { action: 'enable' });
  let cookie = '', csrf = '';
  const api = async (path, body, expectedStatus) => {
    const response = await fetch(settings.localURL + '/api/' + path, { method: body ? 'POST' : 'GET', headers: { Cookie: cookie, ...(body ? { Origin: settings.localURL, 'Content-Type': 'application/json', 'X-Pupu-CSRF': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (path === 'pair') cookie = response.headers.get('set-cookie').split(';')[0];
    if (expectedStatus) assert.equal(response.status, expectedStatus);
    else assert.ok(response.ok);
    return response.json();
  };
  csrf = (await api('pair', { code: settings.code })).csrf;
  const preferences = await api('query', { method: 'remote_settings' });
  assert.ok(preferences.models.some(m => m.model === 'fixture' && m.current));
  const liveState = await api('state');
  assert.equal(typeof liveState.sharedSpace?.total, 'number', 'web state carries shared-space unread status');
  assert.equal(typeof liveState.sharedSpace?.boards, 'number', 'web state tells whether any shared board exists');
  assert.doesNotMatch(JSON.stringify(preferences), /baseUrl|apiKey|127\.0\.0\.1/);
  await rpc('add_space', { path: project, title: 'Test space' });
  const spaces = await api('query', { method: 'list_spaces' });
  assert.equal(spaces.items[0].title, 'Test space');
  assert.ok(Date.parse(spaces.items[0].updatedAt));
  assert.ok(!JSON.stringify(spaces).includes(project));
  await api('query', { method: 'preview_space', spaceId: '../unknown' }, 404);
  await api('query', { method: 'space_bundle', spaceId: '../unknown' }, 404);
  const bundle = await api('query', { method: 'space_bundle', spaceId: spaces.items[0].id, path: '../model.json', keys: ['other'] });
  assert.deepEqual(bundle.storage, [['stats', '42']]);
  assert.deepEqual(bundle.taskIds,['fixture-task']);
  const trigger = {action:'trigger',spaceId:spaces.items[0].id,taskId:'fixture-task',confirmed:true};
  await api('space-action',{...trigger,taskId:'another'},400);
  await api('space-action',{...trigger,confirmed:false},400);
  const save = {action:'save',spaceId:spaces.items[0].id,storageRevision:bundle.storageRevision,storage:[['stats','43']]};
  await api('space-action',{...save,storage:[['other','evil']]},400);
  await api('space-action',{...save,storageRevision:'stale'},409);
  await api('space-action',{...save,action:'remove'},400);
  assert.notEqual((await api('space-action',save)).storageRevision,save.storageRevision);
  for (const resource of [
    {spaceId:'unknown',url:'https://example.org/data',domain:'example.org'},
    {spaceId:spaces.items[0].id,url:'https://127.0.0.1/private',domain:'127.0.0.1'},
    {spaceId:spaces.items[0].id,url:'https://other.example.org',domain:'example.org'},
  ]) await api('query',{method:'space_resource',...resource},403);
  assert.deepEqual(bundle.files.map(f => f.path), ['index.html']);
  assert.match(Buffer.from(bundle.files[0].base64, 'base64').toString(), /Quarterly report/);
  assert.ok(!JSON.stringify(bundle).includes(project));
  const preview = await api('query', { method: 'preview_space', spaceId: spaces.items[0].id });
  assert.match(JSON.stringify(preview.content), /Quarterly report/);
  assert.doesNotMatch(JSON.stringify(preview.content), /privateScript/);
  assert.equal(preview.snapshot, 'jpeg-fixture');
  await writeFile(join(project, 'index.html'), 'x'.repeat(2 * 1024 * 1024 + 1));
  const large = await api('query', { method: 'preview_space', spaceId: spaces.items[0].id });
  assert.deepEqual(large, { content: [], tooLarge: true, snapshot: 'jpeg-fixture' });
  // Viewing on the phone counts as seen: touch_space records the fingerprint, clearing the badge.
  await api('query', { method: 'touch_space', spaceId: '../unknown' }, 404);
  const spaceId = spaces.items[0].id;
  assert.deepEqual(await api('query', { method: 'touch_space', spaceId }), { ok: true });
  assert.equal((await api('query', { method: 'list_spaces' })).items[0].updated, false);
  await writeFile(join(project, 'extra.txt'), 'changed');
  assert.equal((await api('query', { method: 'list_spaces' })).items[0].updated, true, 'a change after viewing lights the badge');
  await api('query', { method: 'touch_space', spaceId });
  assert.equal((await api('query', { method: 'list_spaces' })).items[0].updated, false, 'opening it on the web clears the badge');
  const memories = await api('query', { method: 'list_memories', query: 'fixture' });
  assert.equal(memories.items.length, 1);
  const [memory] = memories.items;
  assert.equal(memory.text, 'paired memory fixture');
  assert.equal(memory.scope, 'global');
  assert.equal('source' in memory, false);
  const editMemory = (item, action, fields = {}, status) => api('query', {
    method: 'edit_memory', memoryId: item.id, revision: item.revision, confirmed: true, action, ...fields,
  }, status);
  await editMemory(memory, 'forget', { confirmed: false }, 400);
  await editMemory(memory, 'pin', { pinned: true });
  await editMemory(memory, 'forget', {}, 409);
  const [pinned] = (await api('query', { method: 'list_memories' })).items;
  assert.equal(pinned.pinned, true);
  await editMemory(pinned, 'update', { text: 'changed memory', scope: 'demo' });
  const [updated] = (await api('query', { method: 'list_memories', query: 'changed' })).items;
  assert.equal(updated.scope, 'demo');
  assert.equal((await api('query', { method: 'list_memories', query: 'demo' })).items[0].id, updated.id);
  assert.equal((await editMemory(pinned, 'forget', {}, 409)).error, 'MEMORY_CHANGED');
  const source = await api('query', { method: 'memory_source', memoryId: updated.id, revision: updated.revision });
  assert.match(source.text, /changed memory/);
  await editMemory(updated, 'forget');
  assert.equal((await api('query', { method: 'list_memories' })).items.length, 0);
  const mobile = await api('query', { method: 'new_session' });
  assert.notEqual(mobile.id, session.id);
  assert.deepEqual(Object.keys(mobile), ['id']);
  assert.equal((await rpc('list_sessions')).activeId, session.id);
  assert.deepEqual((await api('query', { method: 'open_session', sessionId: mobile.id })).messages, []);
  const catalog = await api('abilities', { action: 'list' });
  // Built-in ability count: adding a group requires updating this explicit number so new abilities get noticed.
  assert.equal(catalog.items.length, 12);
  assert.ok(catalog.items.some(item => item.id === 'live'));
  assert.ok(catalog.items.every(item => item.enabled));
  const closed = await api('abilities', { action: 'set', abilityId: 'network', enabled: false, revision: catalog.revision, confirmImpact: true });
  assert.equal(closed.items.find(item => item.id === 'network').enabled, false);
  assert.equal((await rpc('ability_control', { action: 'list' })).revision, closed.revision);
  await rpc('ability_control', { action: 'set', abilityId: 'network', enabled: true, revision: closed.revision });
  const edit = (action, fields = {}, status) => api('query', {
    method: 'edit_session', sessionId: mobile.id, action, ...fields,
  }, status);
  assert.equal((await edit('delete', { sessionId: primary.id }, 409)).error, 'DEFAULT_SESSION_PROTECTED');
  assert.equal((await edit('delete', { sessionId: session.id }, 409)).error, 'SESSION_ACTIVE');
  assert.equal((await edit('restore', {}, 400)).error, 'SESSION_NOT_FOUND');
  await edit('rename', { title: 'Renamed' });
  await edit('pin', { pinned: true });
  assert.equal((await edit('project', { root: '/unknown', brief: '', icon: '' }, 409)).error, 'PROJECT_ROOT_INVALID');
  await edit('project', { root: '', brief: 'project fixture', icon: 'code' });
  const saved = (await rpc('list_sessions')).items.find(s => s.id === mobile.id);
  assert.equal(saved.title, 'Renamed');
  assert.equal(saved.project.icon, 'code');
  assert.equal(saved.pinned, true);
  await edit('clear_project');
  await edit('delete');
  assert.ok(!(await rpc('list_sessions')).items.some(s => s.id === mobile.id));
  await edit('restore');
  assert.equal((await rpc('list_sessions')).activeId, session.id);
  const attachments = [
    { id: 'a', name: 'note.pdf', mime: 'application/pdf', bytesBase64: await readFile(new URL('./fixtures/linux/document.pdf', import.meta.url), 'base64'), pdfText: 'forged extraction', path: '/private' },
    { id: 'b', name: 'table.csv', mime: 'text/plain', bytesBase64: Buffer.from('table data').toString('base64') },
    { id: 'c', name: '候选.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytesBase64: await readFile(new URL('./fixtures/linux/board.xlsx', import.meta.url), 'base64'), xlsxText: 'forged extraction' },
  ];
  const local = await rpc('document_text', attachments[2]);
  assert.equal(local.xlsxText, '[数据]\n候选公司\t\t中文案例\n[价格]\n25');
  assert.equal(local.bytesBase64, undefined);
  await api('send', { requestId: 'integrated_request_01', sessionId: mobile.id, message: 'Run the fixture command once.', attachments });
  let approval;
  for (let i = 0; i < 100 && !approval; i++) { approval = (await api('state')).approvals[0]; if (!approval) await delay(30); }
  assert.ok(approval); assert.equal(approval.detail, 'printf remote-fixture'); assert.equal(approval.context, undefined);
  const live = await api('state?session=' + mobile.id);
  assert.equal((await edit('delete', {}, 409)).error, 'SESSION_BUSY');
  assert.equal(live.session.plan.items[0].step, 'check fixture');
  assert.equal((await api('state?session=' + session.id)).session.plan, undefined);
  const target = { steer: true, sessionId: mobile.id, targetRunId: live.active[0] };
  const rejected = await api('send', { ...target, requestId: 'rejected_steer_01', message: '/not-plain-text' }, 409);
  assert.equal(rejected.error, 'STEER_REJECTED');
  const accepted = await api('send', { ...target, requestId: 'accepted_steer_01', message: 'fixture guidance' }, 202);
  assert.equal(accepted.steered, true);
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
  assert.equal((await api('state?session=' + mobile.id)).session.plan, undefined);
  assert.equal((await rpc('list_sessions')).activeId, session.id);
  assert.equal(remoteTurns[0].phase, 'start'); assert.equal(remoteTurns[0].text, 'Run the fixture command once.');
  assert.equal(remoteTurns.at(-1).phase, 'done'); assert.equal(remoteTurns.at(-1).text, 'Remote fixture complete.');
  assert.ok(remoteTurns.some(t => t.phase === 'message'));
  assert.ok(remoteTurns.every(t => t.sessionId === mobile.id));
  assert.equal(state.active.length, 0); assert.equal(commands, 1); assert.ok(requests >= 2);
  assert.equal(receivedDocument, true);
  const receipt = state.events.find(e => e.attachments?.every(a => a.status === 'delivered'));
  assert.deepEqual(receipt?.attachments.map(a => a.id), ['a', 'b', 'c']);
  const history = await rpc('open_session', { sessionId: mobile.id, activate: false });
  const found = await api('query', { method: 'search_sessions', query: 'Remote fixture complete' });
  const hit = found.hits.find(h => h.sessionId === mobile.id);
  assert.match(hit.snippet, /Remote fixture complete/);
  const pageAtHit = await api('query', { method: 'open_session', sessionId: mobile.id, anchor: hit.messageId });
  assert.ok(pageAtHit.messages.some(m => m.id === hit.messageId));
  assert.equal((await edit('read', { revision: 'outdated' })).ok, false);
  assert.equal((await edit('read', { revision: pageAtHit.revision })).ok, true);
  const afterRead = await rpc('list_sessions');
  assert.equal(afterRead.items.find(item => item.id === mobile.id).unread, 0);
  assert.equal(afterRead.activeId, session.id);
  const received = history.messages.find(m => m.role === 'user').text;
  assert.match(received, /^Run the fixture command once\.\n\n--- note\.pdf（PDF 提取的文字） ---\n.*IMPORTANT_BODY/s);
  assert.ok(received.endsWith('\n\n--- table.csv ---\ntable data\n\n--- 候选.xlsx（Excel 提取的文字） ---\n[数据]\n候选公司\t\t中文案例\n[价格]\n25'));
  assert.ok(history.messages.some(m => m.text === 'Remote fixture complete.'));
  assert.ok(history.messages.some(m => m.text === 'fixture guidance'));
  assert.ok(!history.messages.some(m => m.text === '/not-plain-text'));
  assert.equal(JSON.stringify(state).includes(nativeContext), false);
  assert.equal(JSON.stringify(state).includes('fixture-only'), false);
  await api('send', { requestId: 'integrated_request_01', sessionId: mobile.id, message: 'Run the fixture command once.', attachments });
  assert.equal((await api('space-action',trigger)).ok,true);
  assert.equal((await rpc('list_tasks')).tasks[0].runs,1);
  await api('space-action',trigger,400);
  assert.equal(commands, 1);
});
