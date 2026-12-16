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

// 1x1 PNG; compare bytes with what was really sent.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AARAAJ/wH0mB0AAAAASUVORK5CYII=', 'base64');

/// Real chain: written into the session, read from the file, served over HTTP —
/// no fixture; otherwise it proves nothing.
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
    // Same temperament as the real backend: only the query path returns; the main handler prints one line.
    // Previously this returned data regardless, hiding the empty-image bug.
    dispatch: (request, query) => request.method === 'message_image'
      ? (query === true ? history.messageImage(request.sessionId, request.messageId, request.index) : undefined)
      : { items: [{ id, title: 'x', kind: 'chat' }], activeId: id } });
  const info = await bridge.enable();
  // Order matters: closing the bridge writes state to root; deleting the dir first gives ENOENT.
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
  // The image must not travel in the message list: that message carries metadata only.
  assert.equal(typeof shown.images[0].bytes, 'number');
  assert.equal((await get(path)).status, 401, '没配对的设备连一张图都不该拿到');
  const hit = await get(path, cookie);
  assert.equal(hit.status, 200);
  assert.equal(hit.type, 'image/png');
  assert.deepEqual(hit.body, PNG, '手机拿到的字节必须和发出去那张一模一样');
});
