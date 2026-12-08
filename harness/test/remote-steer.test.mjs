import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { RemoteBridge } from '../remote/remote.mjs';

// 忙的时候（引擎在跑一轮）available 一定是 false：它内部要求 !activeRun && !agentBusy。
// 插话恰恰发生在这个状态里，所以这条路径必须能走通，不能被 available 挡住。
async function fixture(t, { available }) {
  const calls = [];
  const bridge = new RemoteBridge({
    port: 0,
    available,
    folders: () => [],
    revision: () => null,
    // 真实宿主里 handleRequest 是同步的，dispatch 返回 undefined：这里必须照着它测。
    dispatch: request => { calls.push(request); },
  });
  const info = await bridge.enable();
  t.after(() => bridge.disable());
  const base = info.localURL;
  let cookie = '', csrf = '';
  const request = async (path, body) => new Promise((resolve, reject) => {
    const req = httpRequest(base + path, {
      headers: { 'Content-Type': 'application/json', Origin: base, 'X-Pupu-CSRF': csrf, Cookie: cookie },
      method: 'POST',
    }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, value: JSON.parse(text || '{}'), headers: response.headers }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  const pair = await request('/api/pair', { code: info.code });
  cookie = pair.headers['set-cookie'][0].split(';')[0];
  csrf = pair.value.csrf;
  return { bridge, calls, request };
}

function openTurn(bridge) {
  const device = [...bridge.devices.values()][0];
  bridge.operations.set(`${device.id}:req-1`, {
    deviceId: device.id,
    fingerprint: 'x',
    runId: 'remote_one',
    context: 'ctx',
    ended: false,
  });
  return device;
}

test('a plain message steers the running turn even while the engine is busy', async t => {
  const f = await fixture(t, { available: () => false });
  openTurn(f.bridge);
  const result = await f.request('/api/send', { requestId: 'abcdefghijklmnop', message: '停一下', sessionId: 's1' });
  assert.equal(result.status, 202, JSON.stringify(result.value));
  assert.equal(result.value.steered, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, 'remote_steer');
  assert.equal(f.calls[0].message, '停一下');
});

test('a message with attachments is refused instead of being steered', async t => {
  const f = await fixture(t, { available: () => false });
  openTurn(f.bridge);
  const result = await f.request('/api/send', {
    requestId: 'abcdefghijklmnop',
    message: '看这张',
    sessionId: 's1',
    attachments: [{ name: 'a.png', mime: 'image/png', bytesBase64: 'AAAA' }],
  });
  assert.equal(result.status, 409);
  assert.equal(result.value.error, 'PUPU_BUSY_ATTACHMENT');
  assert.equal(f.calls.length, 0, 'nothing is steered when there are pictures');
});
