import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { ForegroundSend } from '../store/foreground-send.mjs';

const message = '1、创建运营目录\n2、查询报表';

test('only recover ordinary unfinished text once in the original session', async t => {
  const root = await mkdtemp(join(tmpdir(), 'draft-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const drafts = new ForegroundSend(root);
  for (const request of [{message:'api_key=fixture'}, {message, attachments:[{}]}, {message, spaceContext:{}}]) {
    assert.equal(drafts.begin(request), undefined);
    assert.equal(existsSync(drafts.file), false);
  }
  const finish = drafts.begin({message});
  finish();
  assert.equal(drafts.recover(), undefined);
  drafts.begin({message});
  assert.equal(drafts.recover(), message);
  assert.equal(drafts.recover(), undefined);
  drafts.begin({message});
  await writeFile(drafts.active, JSON.stringify({path:'other'}));
  assert.equal(drafts.recover(), undefined);
});

test('cancel a queued desktop send immediately and recover an interrupted one without replay', {timeout:20000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-draft-'));
  const file = new ForegroundSend(root).file;
  let calls = 0;
  const provider = createServer(req => { req.resume(); calls++; });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  let child;
  async function close() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const exit = once(child, 'exit');
    child.kill('SIGKILL');
    await exit;
  }
  t.after(async () => {
    await close();
    provider.closeAllConnections();
    provider.close();
    await rm(root, {recursive:true, force:true});
  });
  await writeFile(join(root, 'model.json'), JSON.stringify({
    provider:'pupu-custom', model:'fixture', baseUrl:'http://127.0.0.1:' + provider.address().port + '/v1',
  }));
  const send = data => child.stdin.write(JSON.stringify(data) + '\n');
  const replies = new Map();
  async function waitFor(condition, label) {
    for (let i = 0; i < 500; i++) {
      if (condition()) return;
      await delay(15);
    }
    assert.fail('Timed out waiting for ' + label);
  }
  async function start() {
    replies.clear();
    child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url)), root], {
      env:{...process.env, PUPU_REMOTE_PORT:'0', PI_CODING_AGENT_DIR:join(root,'pi')},
      stdio:['pipe','pipe','inherit'],
    });
    createInterface({input:child.stdout}).on('line', line => {
      const event = JSON.parse(line);
      if (event.hostId) send({hostId:event.hostId, value:true});
      if (event.result || event.error) replies.set(event.id, event);
    });
    send({id:1, method:'init', apiKey:'fixture-only', roots:[]});
    await waitFor(() => replies.has(1), 'init');
    return replies.get(1).result;
  }
  await start();
  send({id:2, method:'new_session'});
  await waitFor(() => replies.has(2), 'session');
  send({id:3, method:'send', message:'hold'});
  await waitFor(() => calls === 1, 'first model request');
  assert.equal(existsSync(file), false, 'accepted messages must not return as drafts');
  send({id:4, method:'send', message});
  send({method:'abort', requestId:4});
  await waitFor(() => replies.has(4), 'queued cancellation');
  assert.ok(replies.get(4).result);
  assert.equal(replies.has(3), false);
  assert.equal(existsSync(file), false);
  send({id:5, method:'send', message});
  await waitFor(() => existsSync(file), 'pending draft');
  await close();
  assert.equal((await start()).recoveredDraft, message);
  assert.equal(existsSync(file), false);
  assert.equal(calls, 1);
});
