import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
import { FileAccess } from '../store/files.mjs';
import { RemoteBridge } from '../remote/remote.mjs';

// 1x1 的 PNG，跟真发出去的那张比字节。
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AARAAJ/wH0mB0AAAAASUVORK5CYII=', 'base64');

/// 这一条走的是真链条：真的写进会话 → 真的从文件读回来 → 真的从 HTTP 吐出去。
/// 中间不塞任何 fixture 假数据，否则证明不了手机拿到的就是当时那张图。
test('the phone reads back the exact bytes Pupu sent', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-remote-image-data-'));
  const work = await mkdtemp(join(tmpdir(), 'pupu-remote-image-work-'));
  const folder = join(work, 'work');
  await mkdir(folder, { recursive: true });
  const image = join(folder, 'chart.png');
  await writeFile(image, PNG);

  const files = new FileAccess(root, null);
  await files.setRoots([folder]);
  const history = new SessionHistory(root);
  const { id } = await history.create();
  const { items } = await history.inventory();
  const manager = SessionManager.open(items.find(s => s.id === id).path, join(root, 'sessions'), root);
  const [tool] = PiEngine.prototype.imageTools({ manager, files });
  await tool.execute('call-1', { path: image, caption: '就是这张' });

  const opened = await history.open(id, false);
  const shown = opened.messages.find(m => m.text === '就是这张' && m.images?.length);
  assert.ok(shown, '消息里要带「有一张图」这条信息');

  const bridge = new RemoteBridge({ port: 0, root, available: () => true, folders: () => [], revision: () => null,
    // 跟真后端一个脾气：只有查询口会 return 结果，主请求处理只往 stdout 丢一行。
    // 之前这里不分青红皂白就给数据，于是「图取回来是空的」这个 bug 在测试里根本不存在。
    dispatch: (request, query) => request.method === 'message_image'
      ? (query === true ? history.messageImage(request.sessionId, request.messageId, request.index) : undefined)
      : { items: [{ id, title: 'x', kind: 'chat' }], activeId: id } });
  const info = await bridge.enable();
  // 拆的顺序不能反：桥关的时候还会往 root 里写一次状态，先把目录删了就报 ENOENT。
  t.after(async () => { await bridge.disable(); await rm(root, { recursive: true, force: true }); await rm(work, { recursive: true, force: true }); });
  const base = info.localURL;

  const get = (path, cookie) => new Promise((resolve, reject) => {
    const req = httpRequest(base + path, { headers: cookie ? { Cookie: cookie } : {} }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, type: response.headers['content-type'], body: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.end();
  });
  const cookie = await new Promise((resolve, reject) => {
    const req = httpRequest(base + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base } }, response => {
      response.resume(); response.on('end', () => resolve(response.headers['set-cookie'][0].split(';')[0]));
    });
    req.on('error', reject); req.end(JSON.stringify({ code: info.code }));
  });

  const path = `/api/image?sessionId=${encodeURIComponent(id)}&messageId=${encodeURIComponent(shown.id)}&index=0`;
  // 图本身不能在消息列表里被搬一遍：那条消息只带元信息。
  assert.equal(typeof shown.images[0].bytes, 'number');
  assert.equal((await get(path)).status, 401, '没配对的设备连一张图都不该拿到');
  const hit = await get(path, cookie);
  assert.equal(hit.status, 200);
  assert.equal(hit.type, 'image/png');
  assert.deepEqual(hit.body, PNG, '手机拿到的字节必须和发出去那张一模一样');
});
