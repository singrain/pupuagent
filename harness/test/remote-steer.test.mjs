import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { RemoteBridge } from '../remote/remote.mjs';

// While busy (a turn running) available is false by design (!activeRun && !agentBusy) —
// yet steering happens exactly then, so this path must not be gated by available.
async function fixture(t, { available, ack = r => ({ accepted: true, targetRunId: r.targetRunId }) }) {
  const calls = [];
  const bridge = new RemoteBridge({
    port: 0,
    available,
    folders: () => [],
    revision: () => null,
    dispatch: request => { calls.push(request); return ack(request); },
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
    runId: 'remote_one', sessionId: 's1',
    context: 'ctx',
    ended: false,
  });
  return device;
}

test('an explicit instruction steers the running turn even while the engine is busy', async t => {
  const f = await fixture(t, { available: () => false });
  openTurn(f.bridge);
  const result = await f.request('/api/send', { requestId: 'abcdefghijklmnop', message: '停一下', sessionId: 's1', steer: true, targetRunId: 'remote_one' });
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

const instruction = { requestId: 'steer_request_12345', message: '换个方向', sessionId: 's1', steer: true, targetRunId: 'remote_one' };
test('ordinary sends, mode changes and stale or foreign targets never steer', async t => {
  const f = await fixture(t, { available: () => false });
  openTurn(f.bridge);
  for (const patch of [{ steer: false }, { mode: 'plan' }, { targetRunId: 'old' }, { sessionId: 'other' }]) {
    assert.equal((await f.request('/api/send', { ...instruction, ...patch })).status, 409);
  }
  assert.equal(f.calls.length, 0);
});

test('only a matching accepted engine receipt permits success, including retries', async t => {
  for (const ack of [undefined, { accepted: false }, { accepted: true, targetRunId: 'old' }, { accepted: true, targetRunId: 'remote_one' }]) {
    const f = await fixture(t, { available: () => false, ack: async () => ack });
    openTurn(f.bridge);
    for (let i = 0; i < 2; i++) {
      const result = await f.request('/api/send', instruction);
      assert.equal(result.status, ack?.targetRunId === 'remote_one' ? 202 : 409);
    }
    assert.equal(f.calls.length, 1);
  }
});
