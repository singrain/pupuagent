import assert from 'node:assert/strict';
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
  const provider = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push({ body, auth:req.headers.authorization });
    const delta = body.tools?.length === 1 && body.tools[0].function.name === 'report_task_state'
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
  const regular = {cookie, csrf};
  await api('linux', {action:'list'}, 403);
  await api('linux', {...candidate, admin:true}, 403);
  await api('linux/channels', {action:'list'}, 403);
  await api('linux/channels', {action:'connect',channelId:'wecom',admin:true}, 403);
  assert.equal((await api('state')).linux.configured, managed);
  await api('pair', {code:await control('admin')});
  const admin = {cookie, csrf};
  csrf = 'invalid';
  await api('linux', {action:'list'}, 403);
  csrf = admin.csrf;
  const info = await api('linux', {action:'list'});
  const {channels} = await api('linux/channels', {action:'list'});
  assert.deepEqual(channels.map(c => c.id), ['wecom','weixin']);
  assert.ok(channels.every(c => !c.configured && !('secret' in c)));
  await api('linux/channels', {action:'connect',channelId:'wecom',botId:'bot',secret:key}, 400);
  assert.equal(info.managed, managed);
  assert.equal(info.devices.length, 2);
  assert.ok(info.devices.find(d => d.current).admin);
  await api('linux', {action:'revoke', id:info.devices.find(d => d.current).id}, 400);
  await api('linux', {action:'revoke', id:info.devices.find(d => !d.current).id});
  cookie = regular.cookie;
  await api('state', null, 401);
  cookie = admin.cookie;
  if (managed) {
    assert.equal((await api('linux', candidate, 400)).error, 'MODEL_MANAGED');
  } else {
    await api('linux', {...candidate, baseUrl:'http://example.org'}, 400);
    await api('linux', {...candidate, key:''}, 400);
    const saved = await api('linux', candidate);
    assert.equal(saved.model, candidate.model);
    assert.ok(!JSON.stringify(saved).includes(key));
    assert.equal((await stat(join(root, 'linux-model.json'))).mode & 0o777, 0o600);
    assert.equal(requests.length, 1);
    assert.ok(!requests[0].body.tools?.length);
    requests.length = 0;
    const failed = await api('linux', {...candidate, baseUrl:'http://127.0.0.1:1/v1', model:'bad'}, 400);
    assert.equal(failed.error, 'MODEL_CHECK_FAILED');
    assert.equal((await api('linux', {action:'list'})).model, candidate.model);
  }
  const state = await api('state');
  assert.ok(state.available);
  const abilities = await api('abilities', {action:'list'});
  assert.ok(!abilities.items.some(a => ['desktop','codex'].includes(a.id)));
  for (const id of ['files','commands','spaces']) assert.ok(abilities.items.some(a => a.id === id));
  const rejected = await api('abilities', {
    action:'set', abilityId:'desktop', enabled:true, revision:abilities.revision,
  }, 409);
  assert.equal(rejected.error, 'ABILITY_INVALID');
  const list = await api('query', {method:'list_sessions'});
  assert.equal(list.items.length, 1);
  const sessionId = list.items[0].id;
  const attachments = [{
    name:'board.xlsx', mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    bytesBase64:await readFile(new URL('./fixtures/linux/board.xlsx',import.meta.url),'base64'),
    xlsxText:'browser-injection',
  }];
  await api('send', {sessionId, requestId:'linux_test_message', message:'linux test message', attachments}, 202);
  for (let i=0; i<150; i++) {
    const state = await api('state');
    if (state.receipts.some(r => r.ended)) break;
    await delay(50);
  }
  assert.ok(requests.length, logs);
  assert.equal(requests[0].auth, 'Bearer ' + key);
  const input = JSON.stringify(requests[0].body.messages);
  assert.match(input, /linux-headless/);
  assert.match(input, /中文案例/);
  assert.doesNotMatch(input, /browser-injection/);
  assert.ok(!requests[0].body.tools.some(tool => /^(desktop_|codex_|mcp_|request_folder|skill_)/.test(tool.function.name)));
  for (const name of ['file_write','file_read','send_image','run_command','spaces_import'])
    assert.ok(requests[0].body.tools.some(t => t.function.name === name),name);
  await stop();
  assert.equal(await start(), 1);
  assert.equal((await api('state')).csrf, csrf);
  assert.equal((await api('linux', {action:'list'})).model, 'fixture');
  const history = await api('query', {method:'open_session', sessionId});
  assert.ok(history.messages.some(m => m.text === 'Hello from Pupu Linux.'), JSON.stringify(history));
  await api('pair', {code:await control('pair'), admin:true});
  assert.equal((await api('state')).linux.admin, false);
  await api('linux', {action:'list'}, 403);
  await control('revoke-all');
  await api('state', null, 401);
  assert.ok(!logs.includes(key) && !logs.includes(code) && !logs.includes('linux test message'));
  for (const file of managed ? ['model.json','models.json','remote-access.json'] : ['remote-access.json']) {
    assert.ok(!(await readFile(join(root, file), 'utf8')).includes(key));
  }
});
