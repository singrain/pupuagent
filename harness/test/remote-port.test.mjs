import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteBridge } from '../remote/remote.mjs';

// 退出方式不一定是正常的 ⌘Q：强退、崩溃、关机都可能留下一个占着端口却不应答的
// harness。新的进程绑不上端口，总控页就一直打不开。
async function bridgeAt(port) {
  const root = await mkdtemp(join(tmpdir(), 'port-'));
  const bridge = new RemoteBridge({
    root, port, available: () => true, folders: () => [], revision: () => null, dispatch: () => {},
  });
  return { bridge, root };
}

test('a listener that answers is left alone', async t => {
  const busy = createServer((req, res) => res.end('alive'));
  await new Promise(resolve => busy.listen(0, '127.0.0.1', resolve));
  const port = busy.address().port;
  const { bridge, root } = await bridgeAt(port);

  // 有人正常在服务：重试几次后仍然失败，但绝不把它杀掉。
  await assert.rejects(bridge.listen(), error => error.code === 'EADDRINUSE');
  const still = await new Promise(resolve => {
    fetch(`http://127.0.0.1:${port}/`).then(() => resolve(true), () => resolve(false));
  });
  assert.equal(still, true, 'the live listener survives');

  busy.close();
  await rm(root, { recursive: true, force: true });
  t.diagnostic('ok');
});

test('a port that frees up is picked up on retry', async t => {
  const busy = createServer((req, res) => res.end('alive'));
  await new Promise(resolve => busy.listen(0, '127.0.0.1', resolve));
  const port = busy.address().port;
  const { bridge, root } = await bridgeAt(port);

  const pending = bridge.listen();
  // 第一次失败后进入重试等待，这时把端口让出来。
  await new Promise(resolve => setTimeout(resolve, 300));
  await new Promise(resolve => busy.close(resolve));
  await pending;

  const response = await fetch(`http://127.0.0.1:${bridge.port}/api/hub`);
  assert.ok([200, 403, 401].includes(response.status), `served ${response.status}`);
  await bridge.disable();
  await rm(root, { recursive: true, force: true });
});
