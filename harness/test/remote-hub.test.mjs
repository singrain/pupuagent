import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { writeJson } from '../store.mjs';
import { RemoteBridge } from '../remote/remote.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-hub-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bridge = new RemoteBridge({ root, port: 0, available: () => true, folders: () => [], revision: () => null, dispatch: () => undefined });
  await bridge.listen();
  t.after(() => bridge.close());
  const base = `http://127.0.0.1:${bridge.port}`;
  const call = async (path, body) => {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json', Origin: base },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, value: await response.json().catch(() => ({})) };
  };
  return { root, bridge, base, call };
}

// A machine that never connects: confirms offline is probed, not guessed.
const unreachable = () => ({ id: 'a1', name: '旧机器', url: 'http://127.0.0.1:1', token: 'deadbeef', addedAt: 1 });

test('the hub page is served even when remote access is off', async t => {
  const f = await fixture(t);
  const response = await fetch(`${f.base}/hub`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Pupu 总控/);
  // Role images in the grid must be whitelisted too, or they all break.
  for (const name of ['pupu-idle.png', 'pupu-working.png']) {
    const picture = await fetch(`${f.base}/${name}`);
    assert.equal(picture.status, 200, `${name} must be served`);
    assert.equal(picture.headers.get('content-type'), 'image/png');
  }

  // Remote chat pages stay closed: 503 when remote is off, despite hub access.
  assert.equal((await f.call('/api/state')).status, 503);
});

test('a machine that cannot be reached is reported offline', async t => {
  const f = await fixture(t);
  await writeJson(join(f.root, 'hub.json'), { machines: [unreachable()] });
  const { value } = await f.call('/api/hub');
  assert.equal(value.machines.length, 1);
  assert.equal(value.machines[0].online, false);
  assert.equal(value.machines[0].name, '旧机器');
});

test('renaming and removing keep the list and the file in step', async t => {
  const f = await fixture(t);
  await writeJson(join(f.root, 'hub.json'), { machines: [unreachable()] });

  const renamed = await f.call('/api/hub/rename', { id: 'a1', name: '书房那台' });
  assert.equal(renamed.status, 200);
  assert.equal((await f.call('/api/hub')).value.machines[0].name, '书房那台');

  const removed = await f.call('/api/hub/remove', { id: 'a1' });
  assert.equal(removed.status, 200);
  assert.deepEqual((await f.call('/api/hub')).value.machines, []);
});

test('a known token becomes a cookie without typing the code again', async t => {
  const f = await fixture(t);
  await f.bridge.enable();
  const token = 'already-paired-token';
  const key = createHash('sha256').update(token).digest('hex');
  f.bridge.devices.set(key, { id: 'dev', createdAt: Date.now(), lastSeen: Date.now(), expires: null });

  const response = await fetch(`${f.base}/api/adopt?token=${token}`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.match(response.headers.get('location'), /^\/(\?hub=.+)?$/);
  assert.match(response.headers.get('set-cookie') || '', /pupu_remote=already-paired-token/);

  // Bring the origin back so the page knows where back to hub points.
  const back = await fetch(`${f.base}/api/adopt?token=${token}&hub=${encodeURIComponent('http://127.0.0.1:39431/hub')}`, { redirect: 'manual' });
  assert.equal(back.headers.get('location'), '/?hub=http%3A%2F%2F127.0.0.1%3A39431%2Fhub');

  // Unknown tokens get nothing.
  assert.equal((await fetch(`${f.base}/api/adopt?token=nope`, { redirect: 'manual' })).status, 401);
});

test('clicking a card jumps to that machine with its token', async t => {
  const f = await fixture(t);
  await writeJson(join(f.root, 'hub.json'), {
    machines: [{ id: 'a1', name: '书房那台', url: 'http://127.0.0.1:1', token: 'abc123', addedAt: 1 }],
  });
  const response = await fetch(`${f.base}/api/hub/open?id=a1`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const location = response.headers.get('location');
  assert.match(location, /^http:\/\/127\.0\.0\.1:1\/api\/adopt\?token=abc123&hub=/);
  // With the origin, that page knows to show back to hub.
  assert.match(decodeURIComponent(location), /hub=http:\/\/127\.0\.0\.1:\d+\/hub$/);
});

test('reconnecting swaps the address and token without touching the entry', async t => {
  const f = await fixture(t);
  await writeJson(join(f.root, 'hub.json'), {
    machines: [{ id: 'a1', name: '书房那台', url: 'http://127.0.0.1:1', token: 'old', addedAt: 1 }],
  });
  // Target is unreachable: pairing fails but the record must not be deleted or corrupted.
  const bad = await f.call('/api/hub/reconnect', { id: 'a1', url: 'https://nope.invalid', code: '123' });
  assert.ok(bad.status >= 400);
  const [machine] = (await f.call('/api/hub')).value.machines;
  assert.equal(machine.url, 'http://127.0.0.1:1');
});

test('a forged host cannot reach the hub endpoints', async t => {  const f = await fixture(t);
  const status = await new Promise(resolve => {
    const req = httpRequest(`${f.base}/api/hub`, { headers: { Host: 'evil.example' } }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on('error', () => resolve(0));
    req.end();
  });
  // Remote off gives 503, on gives 403; either way not allowed.
  assert.ok(status >= 400, `expected a refusal, got ${status}`);
});
