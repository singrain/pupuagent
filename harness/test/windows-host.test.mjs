import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, mkdir, readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('Windows chat host scopes credentials and restores conversation after EOF', {timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'Pupu 测试 '));
  const requests = [], approvals = [];
  const workspace = await realpath(await mkdtemp(join(tmpdir(),'Pupu documents ')));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const pending = [];
  let sequence = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      assert.equal(req.headers.authorization, 'Bearer pupu-test-secret');
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({data:[{id:'pupu-test'}]}));
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(req.headers.authorization, 'Bearer pupu-test-secret');
    requests.push(body);
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    const call = pending.shift();
    const reply = call ? {role:'assistant',tool_calls:[{index:0,id:'call_local'+(++sequence),type:'function',
      function:{name:call[0],arguments:JSON.stringify(call[1])}}]} : {role:'assistant',content:'Hello Pupu'};
    for (const delta of [reply, {}]) {
      res.write('data: ' + JSON.stringify({id:'fixture', object:'chat.completion.chunk', created:1,
        model:'pupu-test', choices:[{index:0, delta, finish_reason:delta === reply ? null : call ? 'tool_calls' : 'stop'}]}) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let child;
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    if (child?.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(root, {recursive:true, force:true});
  });
  function launch() {
    const entry = process.env.PUPU_TEST_SERVER || fileURLToPath(new URL('../server.mjs', import.meta.url));
    child = spawn(process.execPath, [entry, root, '--windows'], {
      cwd:root, stdio:['pipe','pipe','inherit'], env:{...process.env, PUPU_REMOTE_PORT:'0', PI_CODING_AGENT_DIR:join(root,'pi')},
    });
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    let id = 0;
    return async (method, args = {}) => {
      child.stdin.write(JSON.stringify({id:++id, method, ...args}) + '\n');
      for (;;) {
        const line = await lines.next();
        assert.ok(!line.done, 'unexpected EOF');
        const event = JSON.parse(line.value);
        if (event.hostId) {
          assert.equal(event.method,'windowsAction');
          approvals.push(event.args.operation);
          const {operation,detail} = event.args;
          if (operation === 'extension') {
            assert.match(detail.detail,/https:\/\/example.org\/mcp/);
            child.stdin.write(JSON.stringify({hostId:event.hostId,value:true})+'\n');
            continue;
          }
          if (operation === 'saveText') {
            assert.deepEqual(detail,{path:join(workspace,'report.md'),content:'done',previous:null});
          }
          const value = operation === 'workspace' ? workspace : operation === 'saveText' ? true : join(root,'picked.txt');
          child.stdin.write(JSON.stringify({hostId:event.hostId,value})+'\n');
          continue;
        }
        if (event.id !== id) continue;
        if (event.error) throw Error(event.error);
        if (event.result) return event.result;
      }
    };
  }
  async function close() {
    const exit = once(child, 'exit');
    child.stdin.end();
    assert.deepEqual(await exit, [0, null]);
  }
  let rpc = launch();
  assert.equal((await rpc('credential_account')).account, null);
  const initial = await rpc('init');
  assert.equal(initial.configured, false);
  assert.equal(initial.imageInputSupported, true);
  const {localURL, enabled} = await rpc('remote_control');
  assert.equal(enabled, false);
  assert.equal((await fetch(localURL + '/hub')).status, 200);
  assert.equal((await fetch(localURL + '/api/state')).status, 503);
  const path = join(root,'dashboard');
  await mkdir(path);
  await writeFile(join(path,'index.html'),'<title>Dashboard</title>');
  const {item} = await rpc('add_space',{path});
  const {url} = await rpc('windows_space',{spaceId:item.id});
  const ticket = new URL(url).hash.slice(1);
  const query = body => fetch(localURL+'/api/local-space',{method:'POST',headers:{origin:localURL,'content-type':'application/json'},body:JSON.stringify(body)});
  const grant = await (await query({ticket,method:'open'})).json();
  assert.equal(grant.item.id,item.id);
  assert.equal((await query({ticket,method:'open'})).status,403);
  const auth = {ticket:grant.ticket,spaceId:item.id};
  assert.equal((await query({...auth,method:'list_sessions'})).status,403);
  assert.equal((await query({...auth,method:'space_bundle',spaceId:'other'})).status,403);
  assert.equal((await query({...auth,method:'save',storageRevision:0,storage:[['a','b']]})).status,200);
  assert.deepEqual((await (await query({...auth,method:'space_bundle'})).json()).storage,[['a','b']]);
  const {code} = await rpc('remote_control', {action:'enable'});
  const pair = await fetch(localURL + '/api/pair', {method:'POST', headers:{origin:localURL, 'content-type':'application/json'}, body:JSON.stringify({code})});
  assert.equal(pair.status, 200);
  const cookie = pair.headers.get('set-cookie').split(';')[0];
  const {channels} = await rpc('channel_state');
  for (const id of ['weixin','wecom']) assert.ok(channels.some(channel=>channel.channelId === id));
  await assert.rejects(rpc('channel_weixin',{action:'qr'}), /MODEL_NOT_CONFIGURED/);
  await rpc('list_tasks');
  await assert.rejects(rpc('run_command'), /HOST_UNSUPPORTED/);
  await assert.rejects(rpc('set_roots'), /HOST_UNSUPPORTED/);
  const send = message => rpc('send', {message});
  for (const value of ['自定义服务', 'http://127.0.0.1:' + server.address().port + '/v1', 'OpenAI']) await send(value);
  assert.equal((await send('pupu-test')).sensitive, true);
  const connected = await send('pupu-test-secret');
  assert.equal(connected.acceptedKey, true, connected.text);
  assert.match(connected.keyAccount, /^svc-[a-f0-9]{24}$/);
  const form = { baseUrl:'http://127.0.0.1:' + server.address().port + '/v1/chat/completions',
    provider:'pupu-custom', key:'pupu-test-secret', model:'pupu-test' };
  await assert.rejects(rpc('model_profiles',{...form,action:'create_live'}), /HOST_UNSUPPORTED/);
  assert.deepEqual((await rpc('model_profiles',{...form,action:'discover'})).models,['pupu-test']);
  const created = await rpc('model_profiles',{...form,action:'create'});
  assert.equal(created.keyAccount, connected.keyAccount);
  const savedProfiles = await rpc('model_profiles',{action:'list'});
  const profileId = savedProfiles.profiles[0].id;
  await rpc('set_ui_pref',{key:'helperProfileId',value:profileId});
  await rpc('set_helper_profile',{profileId,key:form.key});
  assert.equal((await rpc('model_profiles',{action:'list'})).helperProfileId,profileId);
  await assert.rejects(rpc('set_ui_pref',{key:'arbitrary',value:true}),/HOST_UNSUPPORTED/);
  assert.ok(!JSON.stringify(created).includes(form.key));
  assert.equal((await send('你好')).text, 'Hello Pupu');
  assert.match((await send('1分钟后提醒我喝水')).text, /安排好/);
  const turn = requests.find(body => body.tools?.some(tool => tool.function.name === 'remember_fact'));
  assert.ok(turn);
  const names = turn.tools.map(tool => tool.function.name);
  for (const name of ['spawn_helper','shared_board','web_search','web_read','schedule_task','spaces_list','windows_inspect','windows_window','file_workspace','file_save_text','file_create_folder','codex_background','extension_list','extension_manage','extension_search','capability_help','codex_consult']) assert.ok(names.includes(name), names);
  assert.ok(!names.some(name => /^(file_(?!workspace$|save_text$|create_folder$)|run_command|codex(?!_consult$|_background$)|spaces_import|desktop|mcp__)/.test(name)));
  assert.match(JSON.stringify(turn.messages), /Windows/);
  await writeFile(join(root,'picked.txt'),'private content\nsecond line\n');
  pending.push(['windows_inspect',{operation:'lines'}]);
  assert.equal((await send('统计我选择的文件的换行符')).text,'Hello Pupu');
  assert.deepEqual(approvals,['lines']);
  const result = requests.flatMap(r=>r.messages).findLast(m=>m.role==='tool');
  assert.ok(result, requests.map(r=>r.messages.map(m=>m.role).join('/')).join(','));
  assert.match(JSON.stringify(result.content),/lines.*2/);
  assert.doesNotMatch(JSON.stringify(result.content),/private content|picked\.txt/);
  await writeFile(join(workspace,'note.txt'),'fixture note');
  pending.push(['file_workspace',{operation:'read',path:'note.txt'}],
    ['file_save_text',{path:'report.md',content:'done'}]);
  assert.equal((await send('读取笔记并保存报告')).text,'Hello Pupu');
  assert.deepEqual(approvals,['lines','workspace','saveText']);
  assert.equal(await readFile(join(workspace,'report.md'),'utf8'),'done');
  const evidence = JSON.stringify(requests.at(-1).messages);
  assert.match(evidence,/fixture note/);
  assert.ok(!evidence.includes(JSON.stringify(workspace).slice(1,-1)));
  pending.push(['extension_manage',{action:'install',kind:'mcp',id:'sample',url:'https://example.org/mcp'}]);
  await send('安装这个 MCP，但暂不开启');
  assert.equal(approvals.at(-1),'extension');
  assert.match(JSON.stringify(requests.at(-1).messages),/mcp:sample/);
  await close();
  rpc = launch();
  assert.equal((await rpc('credential_account')).account, connected.keyAccount);
  assert.equal((await rpc('init', {apiKey:'pupu-test-secret'})).configured, true);
  assert.equal((await rpc('list_tasks')).tasks.length,1);
  pending.push(['extension_list',{}]);
  const beforeListing = requests.length;
  const answer = await send('帮我检查刚刚安装的 sample 是否已开启');
  const listing = requests.slice(beforeListing).flatMap(item=>item.messages).findLast(item=>item.role==='tool');
  assert.ok(listing,JSON.stringify([answer.text,pending,requests.slice(beforeListing).map(r=>r.messages.map(m=>m.role))]));
  assert.match(JSON.stringify(listing.content),/mcp:sample/);
  assert.match(JSON.stringify(listing.content),/enabled.*false/);
  const restored = await rpc('remote_control');
  assert.equal(restored.enabled, true);
  assert.equal((await fetch(restored.localURL + '/api/state', {headers:{cookie}})).status, 200);
  const {activeId} = await rpc('list_sessions');
  assert.ok(activeId);
  const file = await rpc('document_text', {name:'note.txt',bytesBase64:'SGVsbG8='});
  assert.equal(file.mime,'text/plain');
  assert.equal(file.bytesBase64,undefined);
  await assert.rejects(rpc('document_text',{name:'fake.png',bytesBase64:'SGVsbG8='}),/ATTACHMENT_INVALID/);
  const {hits} = await rpc('search_sessions',{query:'Hello Pupu',scope:'body'});
  const hit = hits.find(h => h.sessionId === activeId && h.messageId);
  assert.ok(hit);
  const page = await rpc('open_session',{sessionId:activeId,focus:hit.messageId,limit:1});
  assert.equal(page.messages[0].id,hit.messageId);
  assert.ok(page.windowEnd > 0);
  const first = await rpc('open_session',{sessionId:activeId,activate:true,focus:hit.messageId,limit:1});
  assert.equal(first.messages[0].id,hit.messageId);
  const previous = await rpc('open_session',{sessionId:activeId,before:page.windowEnd-1,limit:1});
  const {messages} = await rpc('open_session', {sessionId:activeId});
  assert.equal(previous.messages[0].id,messages[page.windowEnd-2].id);
  assert.ok(messages.some(m => m.text === 'Hello Pupu'));
  assert.doesNotMatch(JSON.stringify(messages), /pupu-test-secret/);
  const state = async () => (await fetch(restored.localURL+'/api/state',{headers:{cookie}})).json();
  const headers = {origin:restored.localURL,cookie,'content-type':'application/json','x-pupu-csrf':(await state()).csrf};
  const web = await (await fetch(restored.localURL + '/')).text();
  assert.match(web,/data-host="windows"/);
  const board = await (await fetch(restored.localURL + '/boards?paired=1')).text();
  assert.match(board,/data-paired="1"/);
  assert.equal((await fetch(restored.localURL + '/markdown.js')).status,200);
  const control=async path=>fetch(restored.localURL+'/api/'+path,{method:'POST',headers,body:JSON.stringify({action:'list'})});
  assert.equal((await (await control('permissions')).json()).error,'HOST_UNSUPPORTED');
  assert.equal((await control('boards?paired=1')).status,200);
  const abilities=await (await control('abilities')).json();
  for (const id of ['dream','helper']) assert.ok(abilities.items.some(item=>item.id===id && item.enabled));
  const saveState = storageRevision=>fetch(restored.localURL+'/api/space-action',{method:'POST',headers,
    body:JSON.stringify({action:'save',storageRevision,spaceId:item.id,storage:[['a','updated']]})});
  assert.equal((await saveState(0)).status,409);
  assert.equal((await saveState(1)).status,200);
  const request = {requestId:'windows_remote_turn_1', sessionId:activeId, message:'A message from the phone'};
  const response = await fetch(restored.localURL+'/api/send',{method:'POST',headers,body:JSON.stringify(request)});
  assert.equal(response.status,202);
  let ended = false;
  for(let attempt=0;attempt<100 && !ended;attempt++){
    await new Promise(resolve=>setTimeout(resolve,50));
    ended = (await state()).receipts.some(item=>item.requestId===request.requestId && item.ended);
  }
  assert.ok(ended);
  const phone = requests.find(body => body.tools && JSON.stringify(body.messages).includes(request.message));
  assert.ok(phone);
  assert.ok(phone.tools.some(tool => tool.function.name === 'shared_board'));
  assert.ok(!phone.tools.some(tool => /^(windows_|file_|codex_|extension_manage|extension_search)/.test(tool.function.name)));
  const thread = await rpc('open_session',{sessionId:activeId});
  assert.ok(thread.messages.some(message=>message.text===request.message));
  assert.equal(thread.messages.at(-1).text,'Hello Pupu');
  await rpc('remote_control',{action:'disable'});
  assert.equal((await fetch(restored.localURL+'/api/state',{headers:{cookie}})).status,503);
  assert.equal((await fetch(restored.localURL+'/hub')).status,200);
  assert.equal((await send('继续')).text, 'Hello Pupu');
  await close();
});
