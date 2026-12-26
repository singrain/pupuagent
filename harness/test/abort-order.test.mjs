import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AppStore } from '../store.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';

async function engine(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-abort-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AppStore(root);
  await store.init();
  const instance = new PiEngine(store);
  await instance.init();
  return instance;
}

test('stopping a turn does not wait for desktop control to close', async t => {
  const instance = await engine(t);
  let aborted = false;
  instance.session = { abort: async () => { aborted = true; } };
  // When driver exit or window confirm stalls, this Promise never resolves; previously abort hung here forever.
  instance.desktop = { closeControl: () => new Promise(() => {}) };
  const started = Date.now();
  await instance.abort();
  const waited = Date.now() - started;
  assert.equal(aborted, true, '模型请求必须先停');
  assert.ok(waited < 3000, `中断不能被电脑控制拖住，实际等了 ${waited}ms`);
});

test('a desktop control that closes normally still gets closed before abort returns', async t => {
  const instance = await engine(t);
  let aborted = false, closed = false;
  instance.session = { abort: async () => { aborted = true; } };
  instance.desktop = { closeControl: async () => { closed = true; } };
  await instance.abort();
  assert.equal(aborted, true);
  assert.equal(closed, true);
});

test('stop during model setup is not reset before the first prompt', async t => {
  const instance = await engine(t);
  const ready = Promise.withResolvers(), model = Promise.withResolvers();
  instance.model = () => { ready.resolve(); return model.promise; };
  const reply = instance.run({}, '', 'test');
  await ready.promise;
  await instance.abort();
  model.resolve({});
  await assert.rejects(reply, /CANCELLED/);
  assert.equal(instance._activeTurn,false);
});

test('a cancelled queued turn skips setup without cancelling its predecessor',async t=>{
  const instance = await engine(t);
  instance.model = () => assert.fail('setup should not start');
  await assert.rejects(instance.run({}, '', 'test', undefined, false, {isCancelled:()=>true}), /CANCELLED/);
});

test('folder-first turns can stop and the same engine can then run an analytics query', {timeout:15000}, async t => {
  const { createServer } = await import('node:http');
  const { FileAccess } = await import('../store/files.mjs');
  const instance = await engine(t);
  const folder = '在桌面创建一个 operate 文件夹，作为运营文件夹';
  const analytics = '通过服务账号请求 GA4 数据（模拟）';
  let prompt, waiting, releases = 0, requests = 0;
  instance.files = new FileAccess(instance.store.root, async (method, args) => {
    if (method === 'requestFolder') {
      waiting.resolve(args.requestId);
      return new Promise(() => {});
    }
    if (method === 'desktopCancel' && args.requestId === await waiting.promise) releases++;
  });
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* Drain the local fixture request. */ }
    requests++;
    const needsFolder = prompt.includes(folder);
    const delta = needsFolder ? {role:'assistant',tool_calls:[{
      index:0, id:'folder', type:'function', function:{name:'request_folder',
        arguments:JSON.stringify({reason:'test',path:'/mock/Desktop/operate'})},
    }]} : {role:'assistant',content:'Fixture report'};
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    for (const [part,finish] of [[delta,null],[{},needsFolder?'tool_calls':'stop']]) {
      res.write('data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',model:'fixture',
        choices:[{index:0,delta:part,finish_reason:finish}]})+'\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{ server.closeAllConnections(); server.close(); });
  const config = {provider:'pupu-custom',model:'fixture',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'};
  for (prompt of [folder, analytics, '1、'+folder+'\n2、'+analytics]) {
    waiting = Promise.withResolvers();
    const before = requests;
    const turn = instance.run(config,'test-only',prompt);
    if (prompt.includes(folder)) {
      await Promise.race([waiting.promise,turn.then(()=>assert.fail('folder tool missing'))]);
      await instance.abort();
      await turn.catch(error=>assert.match(error.message,/abort|cancel|停止|中止/i));
      assert.equal(requests,before+1);
    } else {
      assert.match(await turn,/Fixture report/);
    }
    assert.equal(instance._activeTurn,false);
  }
  assert.equal(releases,2);
});
