import assert from 'node:assert/strict';
import { RemoteBridge } from '../remote/remote.mjs';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, stat, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const run = promisify(execFile);
const cwd = new URL('../', import.meta.url);
const node = process.execPath;

for (const managed of [true, false]) test('headless service pairs, chats and survives restart with ' + (managed ? 'environment' : 'Web setup'), {timeout:45000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-'));
  const key = 'private-linux-fixture';
  const keyFile = join(root, 'fixture-key');
  await writeFile(keyFile, key, { mode:0o600 });
  const requests = [];
  let pendingInstall = false;
  const provider = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      assert.equal(req.headers.authorization, 'Bearer ' + key);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({data:[{id:'fixture'}]}));
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push({ body, auth:req.headers.authorization });
    const ask = pendingInstall && body.tools?.some(tool => tool.function.name === 'extension_manage');
    if (ask) pendingInstall = false;
    const delta = ask ? {role:'assistant', tool_calls:[{index:0,id:'install',type:'function',function:{
      name:'extension_manage', arguments:JSON.stringify({action:'install',kind:'mcp',id:'second',url:'https://example.org/second'}) }}]}
      : body.tools?.length === 1 && body.tools[0].function.name === 'report_task_state'
      ? {role:'assistant', tool_calls:[{index:0, id:'done', type:'function', function:{
        name:'report_task_state', arguments:JSON.stringify({state:'completed', reason:'fixture'}) }}]}
      : {role:'assistant', content:'Hello from Pupu Linux.'};
    const chunk = {id:'linux', object:'chat.completion.chunk', model:'fixture', choices:[
      {index:0, delta, finish_reason:delta.tool_calls ? 'tool_calls' : 'stop'}]};
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    res.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n');
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const env = { PATH:process.env.PATH, HOME:root, PUPU_DATA_DIR:root, PUPU_API_KEY_FILE:keyFile,
    PUPU_MODEL:'fixture', PUPU_BASE_URL:'http://127.0.0.1:' + provider.address().port + '/v1',
    PUPU_REMOTE_PORT:'0', PUPU_PUBLIC_URL:'https://linux.example.org', PUPU_TIME_ZONE:'Asia/Shanghai' };
  const candidate = { action:'configure', model:env.PUPU_MODEL, baseUrl:env.PUPU_BASE_URL, key };
  if (!managed) {
    delete env.PUPU_MODEL;
    delete env.PUPU_BASE_URL;
    delete env.PUPU_API_KEY_FILE;
    env.PUPU_ALLOW_LOCAL_MODEL = '1';
  }
  const args = ['server.mjs', '--headless'];
  const control = async action => (await run(node, ['linux.mjs', action], {cwd, env, timeout:5000})).stdout.trim();
  let child, base, logs = '', cookie = '', csrf = '';
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit');
      child.kill('SIGTERM');
      await exit;
    }
  }
  t.after(async () => {
    await stop();
    provider.closeAllConnections();
    provider.close();
    await rm(root, {recursive:true, force:true});
  });
  async function start() {
    child = spawn(node, args, {cwd, env, stdio:['ignore','pipe','pipe']});
    child.stderr.on('data', b => logs += b);
    let line = '';
    child.stdout.on('data', b => { logs += b; line += b; });
    for (let i=0; i<200 && !line.includes('Pupu ready') && child.exitCode === null; i++) await delay(50);
    assert.match(line, /Pupu ready/, logs);
    const status = JSON.parse(await control('status'));
    assert.equal(status.channels.weixin, 'disabled');
    assert.equal(status.timeZone,'Asia/Shanghai');
    base = status.localURL;
    assert.equal(status.publicURL, env.PUPU_PUBLIC_URL);
    return status.devices;
  }
  async function api(path, body, status = 200) {
    const response = await fetch(base + '/api/' + path, { method:body ? 'POST' : 'GET',
      headers:{Cookie:cookie, Origin:base, 'Content-Type':'application/json', 'X-Pupu-CSRF':csrf},
      body:body ? JSON.stringify(body) : undefined });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value).slice(0,200));
    if (path === 'pair' && response.ok) {
      cookie = response.headers.get('set-cookie').split(';')[0];
      csrf = value.csrf;
    }
    return value;
  }
  const dueAt=new Date(Date.now()+3600000).toISOString();
  await writeFile(join(root,'tasks.json'),JSON.stringify({tasks:[{id:'sample',kind:'reminder',
    status:'pending',title:'Sample',text:'Time',dueAt,repeatMinutes:60}],events:[]}));
  const trigger={action:'trigger',confirmed:true,taskId:'sample',runs:0,dueAt};
  assert.equal(await start(), 0);
  await assert.rejects(run(node, args, {cwd, env, timeout:7000}), /PUPU_DATA_DIR_BUSY/);
  assert.match(await (await fetch(base)).text(), /data-host="linux"/);
  assert.equal((await fetch(base + '/hub')).status, 404);
  await api('hub', null, 404);
  await api('state', null, 401);
  const code = await control('pair');
  assert.match(code, /^\d{12}$/);
  await api('pair', {code});
  await api('pair', {code}, 403);
  const first = {cookie, csrf};
  assert.equal((await api('query',{method:'list_tasks'})).items[0].canTrigger,true);
  await api('linux', {action:'list'});
  await api('linux/channels',{action:'list'});
  await api('linux/workspace',{action:'list'});
  await api('linux/extensions',{action:'grants'});
  await api('abilities', {action:'set', abilityId:'mcp:news', enabled:true}, 403);
  csrf = 'invalid';
  for (const [path,body] of [
    ['task',trigger],['linux',candidate],['linux',{action:'diagnostics'}],
    ['linux/extensions',{action:'install',kind:'mcp'}],['linux/channels',{action:'list'}],
    ['linux/spaces',{action:'create'}],['linux/workspace',{action:'add',path:'private'}],
  ]) assert.equal((await api(path,{...body,admin:true},403)).error,'CSRF_INVALID');
  csrf = first.csrf;
  assert.equal((await api('state')).linux.configured, managed);
  await api('pair', {code:await control('admin')});
  const legacy = {cookie, csrf};
  csrf = 'invalid';
  await api('linux', {action:'list'}, 403);
  csrf = legacy.csrf;
  const info = await api('linux', {action:'list'});
  const {channels} = await api('linux/channels', {action:'list'});
  assert.deepEqual(channels.map(c => c.id), ['wecom','weixin']);
  assert.ok(channels.every(c => !c.configured && !('secret' in c)));
  await api('linux/channels', {action:'connect',channelId:'wecom',botId:'bot',secret:key}, 400);
  assert.equal(info.managed, managed);
  assert.equal(info.devices.length, 2);
  assert.ok(info.devices.every(d => !('admin' in d)));
  await api('linux', {action:'revoke', id:info.devices.find(d => d.current).id}, 400);
  await api('linux', {action:'revoke', id:info.devices.find(d => !d.current).id});
  cookie = first.cookie;
  await api('state', null, 401);
  await api('linux',{action:'list'},401);
  cookie = legacy.cookie;
  if (managed) {
    assert.equal((await api('linux', candidate, 400)).error, 'MODEL_MANAGED');
    const id=info.profiles[0].id;
    for(const action of ['switch','remove']) await api('linux',{action,id},400);
    await api('linux',{action:'test',id,baseUrl:'http://127.0.0.1:1/v1',key:'ignored'});
    assert.equal(requests.pop().auth,'Bearer '+key);
  } else {
    await api('linux', {...candidate, baseUrl:'http://example.org'}, 400);
    await api('linux', {...candidate, key:''}, 400);
    const full = {...candidate, baseUrl:candidate.baseUrl + '/chat/completions'};
    const found = await api('linux', {...full, action:'discover'});
    assert.deepEqual(found, {api:'openai-completions', models:['fixture']});
    assert.equal((await api('linux',{action:'list'})).configured, false);
    const saved = await api('linux', full);
    assert.equal(saved.baseUrl, candidate.baseUrl);
    assert.equal(saved.model, candidate.model);
    assert.ok(!JSON.stringify(saved).includes(key));
    assert.equal((await stat(join(root, 'linux-model.json'))).mode & 0o777, 0o600);
    assert.equal(requests.length, 1);
    assert.ok(!requests[0].body.tools?.length);
    requests.length = 0;
    const failed = await api('linux', {...candidate, baseUrl:'http://127.0.0.1:1/v1', model:'bad'}, 400);
    assert.equal(failed.error, 'MODEL_ADDRESS');
    const alternate = {...candidate,model:'second-model',key:'other-private-key'};
    const preview = await api('linux',{...alternate,action:'test'});
    assert.equal(preview.profiles.length,1);
    assert.equal(preview.model,candidate.model);
    const added = await api('linux',alternate);
    assert.equal(added.profiles.length,2);
    assert.equal(added.model,alternate.model);
    assert.equal(requests.at(-1).auth,'Bearer '+alternate.key);
    assert.ok(!JSON.stringify(added).includes(alternate.key));
    const id=saved.profiles[0].id;
    await api('linux',{action:'switch',id,revision:saved.revision},400);
    const helper=await api('linux',{action:'helper',id,revision:added.revision});
    assert.equal(helper.model,alternate.model);
    assert.equal(helper.helperProfileId,id);
    assert.ok(!JSON.stringify(helper).includes(alternate.key));
    const switched=await api('linux',{action:'switch',id,revision:helper.revision});
    assert.equal(requests.at(-1).auth,'Bearer '+key);
    assert.equal(switched.model,candidate.model);
    await api('linux',{action:'remove',id},400);
    await api('linux',{action:'helper',id:switched.profiles[1].id});
    requests.length=0;
    assert.equal((await api('linux', {action:'list'})).model, candidate.model);
  }
  const diagnostics=await api('linux',{action:'diagnostics'});
  assert.equal(diagnostics.timeZone,'Asia/Shanghai');
  assert.ok(diagnostics.storage.data>0 && diagnostics.rss>0 && diagnostics.version);
  assert.ok(!JSON.stringify(diagnostics).includes(key));
  if (!managed) assert.equal(diagnostics.errors[0].phase,'model');
  const state = await api('state');
  assert.ok(state.available);
  const abilities = await api('abilities', {action:'list'});
  assert.ok(!abilities.items.some(a => ['desktop','codex'].includes(a.id)));
  for (const id of ['files','commands','spaces']) assert.ok(abilities.items.some(a => a.id === id));
  const rejected = await api('abilities', {
    action:'set', abilityId:'desktop', enabled:true, revision:abilities.revision,
  }, 409);
  assert.equal(rejected.error, 'ABILITY_INVALID');
  await api('linux/workspace',{action:'add',path:'/etc'},400);
  const extra = await api('linux/workspace',{action:'add',path:'reports'});
  assert.equal(extra.roots.length,2);
  assert.deepEqual((await api('state')).folders,extra.roots);
  await api('linux/workspace',{action:'remove',path:extra.roots[0]},400);
  const {spaceId} = await api('linux/spaces',{action:'create',title:'Board',html:'<h1>Test</h1>'});
  await api('linux/spaces',{action:'import',path:'/etc'},400);
  await api('linux/spaces',{action:'update',spaceId,title:'New board',icon:'chart',pinned:true});
  const board = (await api('query',{method:'list_spaces'})).items.find(i=>i.id===spaceId);
  assert.equal(board.pinned,true);
  assert.equal(board.title,'New board');
  assert.equal(board.path,undefined);
  const bundle = {method:'space_bundle',spaceId};
  assert.equal((await api('query',bundle)).storageRevision,0);
  const save = {action:'save',spaceId,storageRevision:0,storage:[['choice','blue']]};
  await api('linux/spaces',{...save,storage:[['x',4]]},400);
  await api('linux/spaces',save);
  await api('linux/spaces',save,409);
  await api('linux/spaces',{action:'trigger',confirmed:true,spaceId,taskId:'unlisted'},400);
  const install = {action:'install', kind:'mcp', id:'news', url:'https://example.org/mcp'};
  await api('linux/extensions', {...install, url:'https://127.0.0.1/'}, 400);
  const preview = await api('linux/extensions', install);
  assert.match(preview.detail, /example.org/);
  assert.equal((await api('linux/extensions', {action:'apply', token:preview.token})).enabled, false);
  await api('linux/extensions', {action:'apply', token:preview.token}, 400);
  const list = await api('query', {method:'list_sessions'});
  assert.equal(list.items.length, 1);
  const sessionId = list.items[0].id;
  const attachments = [{
    name:'board.xlsx', mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    bytesBase64:await readFile(new URL('./fixtures/linux/board.xlsx',import.meta.url),'base64'),
    xlsxText:'browser-injection',
  }];
  pendingInstall = true;
  await api('send', {sessionId, requestId:'linux_test_message', message:'linux test message', spaceContext:{spaceId,state:{row:'selected-row-3'}}, attachments}, 202);
  let approval;
  for (let i=0; i<100 && !approval; i++) {
    approval = (await api('state')).approvals[0];
    if (!approval) await delay(30);
  }
  assert.match(approval?.detail ?? '', /example.org\/second/, logs);
  await api('approval', {id:approval.id, approved:true});
  for (let i=0; i<150; i++) {
    const state = await api('state');
    if (state.receipts.some(r => r.ended)) break;
    await delay(50);
  }
  assert.ok(requests.length, logs);
  assert.equal((await api('abilities', {action:'list'})).items.find(i => i.id === 'mcp:second')?.enabled, false);
  assert.equal(requests[0].auth, 'Bearer ' + key);
  const input = JSON.stringify(requests[0].body.messages);
  assert.match(input, /linux-headless/);
  assert.match(input, /selected-row-3/);
  assert.match(input, /中文案例/);
  assert.doesNotMatch(input, /browser-injection/);
  assert.ok(!requests[0].body.tools.some(tool => /^(desktop_|codex_|mcp_|request_folder|skill_)/.test(tool.function.name)));
  for (const name of ['file_write','file_read','send_image','run_command','spaces_import','extension_manage','extension_search'])
    assert.ok(requests[0].body.tools.some(t => t.function.name === name),name);
  await stop();
  const sessionsPath = join(root,'remote-access.json');
  const sessions = JSON.parse(await readFile(sessionsPath,'utf8'));
  sessions.devices[0][1].admin = managed;
  await writeFile(sessionsPath,JSON.stringify(sessions));
  assert.equal(await start(), 1);
  assert.equal((await api('state')).csrf, csrf);
  await api('linux',{action:'list'});
  assert.deepEqual((await api('query',bundle)).storage,save.storage);
  await api('linux/spaces',{action:'remove',spaceId});
  await api('query',bundle,404);
  assert.deepEqual((await api('linux/workspace',{action:'list'})).roots,extra.roots);
  assert.equal((await api('linux/workspace',{action:'remove',path:extra.roots[1]})).roots.length,1);
  await api('task',{...trigger,confirmed:false},400);
  await api('task',trigger);
  await api('task',trigger,409);
  const taskRow=(await api('query',{method:'list_tasks'})).items[0];
  assert.equal(taskRow.history[0].status,'completed');
  assert.equal(taskRow.dueAt,dueAt);
  const restored = (await api('abilities', {action:'list'})).items.find(i => i.id === 'mcp:news');
  assert.equal(restored.enabled, false);
  assert.doesNotMatch(JSON.stringify(restored), /example.org/);
  assert.equal((await api('linux', {action:'list'})).model, 'fixture');
  if (!managed) {
    const profiles=(await api('linux',{action:'list'})).profiles;
    assert.equal(profiles[1].model,'second-model');
    assert.equal((await api('linux',{action:'list'})).helperProfileId,profiles[1].id);
    assert.equal((await api('query',{method:'remote_settings'})).models.length,2);
    const removed=await api('linux',{action:'remove',id:profiles[1].id});
    assert.equal(removed.profiles.length,1);
    assert.equal(removed.helperProfileId,'');
    assert.ok(!(await readFile(join(root,'linux-model.json'),'utf8')).includes('other-private-key'));
  }
  if (!managed) {
    await stop();
    const file=join(root,'linux-model.json');
    const legacy=JSON.stringify({provider:'pupu-custom',model:candidate.model,baseUrl:candidate.baseUrl,key});
    await writeFile(file,legacy,{mode:0o600});
    assert.equal(await start(),1);
    const old=await api('linux',{action:'list'});
    assert.equal(old.profiles.length,1);
    assert.equal(old.profiles[0].current,true);
    assert.equal(old.profiles[0].model,candidate.model);
    await api('linux',{action:'test',id:old.profiles[0].id});
    assert.equal(await readFile(file,'utf8'),legacy);
    const upgraded=await api('linux',{...candidate,model:'new-profile',key:'new-secret',revision:old.revision});
    assert.equal(upgraded.profiles[1].id,old.profiles[0].id);
    await api('linux',{action:'switch',id:old.profiles[0].id,revision:upgraded.revision});
    assert.equal(requests.at(-1).auth,'Bearer '+key);
  }
  const history = await api('query', {method:'open_session', sessionId});
  assert.ok(history.messages.some(m => m.text === 'Hello from Pupu Linux.'), JSON.stringify(history));
  const shared = await api('linux/spaces',{action:'create',title:'Shared board',html:'<h1>Hub test</h1>'});
  await api('linux/spaces',{...save,spaceId:shared.spaceId});
  await api('pair', {code:await control('pair'), admin:true});
  assert.ok(!('admin' in (await api('state')).linux));
  await api('linux', {action:'list'});
  await control('revoke-all');
  await api('state', null, 401);
  // The desktop hub and the target must have independent trust stores.
  const hub = new RemoteBridge({root:await mkdtemp(join(root,'desktop-')), port:0});
  t.after(() => hub.close());
  await hub.listen();
  const origin = hub.status().localURL;
  const added = await fetch(origin + '/api/hub/add', {
    method:'POST', headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({name:'Linux',url:base,code:await control('pair')}),
  });
  assert.equal(added.status,200,await added.text());
  const {machines:[machine]} = await (await fetch(origin + '/api/hub')).json();
  assert.equal(machine.online,true);
  const jump = await fetch(origin + '/api/hub/open?id=' + machine.id,{redirect:'manual'});
  assert.equal(jump.status,302);
  const adopt = await fetch(jump.headers.get('location'),{redirect:'manual'});
  assert.equal(adopt.status,302);
  assert.equal(new URL(adopt.headers.get('location'),base).searchParams.get('hub'),origin + '/hub');
  cookie = adopt.headers.get('set-cookie').split(';')[0];
  const hubState = await api('state');
  assert.ok(!('admin' in hubState.linux));
  csrf = hubState.csrf;
  assert.ok((await api('query',{method:'list_spaces'})).items.some(item => item.id === shared.spaceId));
  const page = await api('query',{method:'space_bundle',spaceId:shared.spaceId});
  assert.deepEqual(page.storage,save.storage);
  await api('linux',{action:'list'});
  await api('linux/channels',{action:'list'});
  await api('linux/spaces',{action:'remove',spaceId:shared.spaceId});
  assert.ok(!logs.includes(key) && !logs.includes(code) && !logs.includes('linux test message'));
  for (const file of managed ? ['model.json','models.json','remote-access.json'] : ['remote-access.json']) {
    assert.ok(!(await readFile(join(root, file), 'utf8')).includes(key));
  }
});
