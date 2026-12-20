import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('Windows chat host scopes credentials and restores conversation after EOF', {timeout: 60000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'Pupu 测试 '));
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(req.headers.authorization, 'Bearer pupu-test-secret');
    requests.push(body);
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    for (const delta of [{role:'assistant', content:'Hello Pupu'}, {}]) {
      res.write('data: ' + JSON.stringify({id:'fixture', object:'chat.completion.chunk', created:1,
        model:'pupu-test', choices:[{index:0, delta, finish_reason:delta.content ? null : 'stop'}]}) + '\n\n');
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
      cwd:root, stdio:['pipe','pipe','inherit'], env:{...process.env, PI_CODING_AGENT_DIR:join(root,'pi')},
    });
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    let id = 0;
    return async (method, args = {}) => {
      child.stdin.write(JSON.stringify({id:++id, method, ...args}) + '\n');
      for (;;) {
        const line = await lines.next();
        assert.ok(!line.done, 'unexpected EOF');
        const event = JSON.parse(line.value);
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
  assert.equal(initial.imageInputSupported, false);
  await assert.rejects(rpc('remote_control'), /HOST_UNSUPPORTED/);
  await assert.rejects(rpc('set_roots'), /HOST_UNSUPPORTED/);
  const send = message => rpc('send', {message});
  for (const value of ['自定义服务', 'http://127.0.0.1:' + server.address().port + '/v1', 'OpenAI']) await send(value);
  assert.equal((await send('pupu-test')).sensitive, true);
  const connected = await send('pupu-test-secret');
  assert.equal(connected.acceptedKey, true, connected.text);
  assert.match(connected.keyAccount, /^svc-[a-f0-9]{24}$/);
  assert.equal((await send('你好')).text, 'Hello Pupu');
  assert.equal((await send('1分钟后提醒我喝水')).text, 'Hello Pupu');
  const turn = requests.find(body => body.tools?.some(tool => tool.function.name === 'remember_fact'));
  assert.ok(turn);
  assert.ok(turn.tools.every(tool => ['remember_fact','edit_memory','search_memory','read_memory'].includes(tool.function.name)));
  assert.match(JSON.stringify(turn.messages), /Windows/);
  await close();
  rpc = launch();
  assert.equal((await rpc('credential_account')).account, connected.keyAccount);
  assert.equal((await rpc('init', {apiKey:'pupu-test-secret'})).configured, true);
  const {activeId} = await rpc('list_sessions');
  assert.ok(activeId);
  const {messages} = await rpc('open_session', {sessionId:activeId});
  assert.ok(messages.some(m => m.text === 'Hello Pupu'));
  assert.doesNotMatch(JSON.stringify(messages), /pupu-test-secret/);
  assert.equal((await send('继续')).text, 'Hello Pupu');
  await close();
});
