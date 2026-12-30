import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest, createServer } from 'node:http';
import { test } from 'node:test';
import { writeJson } from '../store.mjs';
import { RemoteBridge } from '../remote/remote.mjs';
import { parseSystemProxy, shouldUseProxy } from '../remote/remote-http.mjs';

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
  const named = await fetch(`${f.base}/api/adopt?token=${token}&hub=${encodeURIComponent('http://127.0.0.1:39431/hub')}&name=${encodeURIComponent('书房那台')}`, { redirect: 'manual' });
  assert.equal(named.headers.get('location'), '/?hub=http%3A%2F%2F127.0.0.1%3A39431%2Fhub&name=%E4%B9%A6%E6%88%BF%E9%82%A3%E5%8F%B0');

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
  // With the origin, that page knows to show back to hub and the agent's user-given name.
  assert.match(decodeURIComponent(location), /hub=http:\/\/127\.0\.0\.1:\d+\/hub&name=书房那台$/);
});

test('remote page shows the hub-assigned agent name beside the pupu mark', async t => {
  const index = await readFile(new URL('../remote/remote-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../remote/remote-web/app.js', import.meta.url), 'utf8');
  const style = await readFile(new URL('../remote/remote-web/style.css', import.meta.url), 'utf8');
  assert.match(index, /<span id="agentName" class="agent-name" hidden><\/span>/);
  assert.match(app, /function initAgentName\(\)/);
  assert.match(app, /localStorage\.setItem\('pupu\.agentName', name\)/);
  assert.match(app, /label\.textContent = name;/);
  assert.match(app, /initAgentName\(\);/);
  assert.match(style, /\.agent-name\s*\{[^}]*background:var\(--solid\);[^}]*color:var\(--solid-text\)/s);
  assert.match(style, /--solid:#2e3338; --solid-text:#ffffff/);
  assert.match(style, /--solid:#e3e5e7; --solid-text:#191b1d/);
});

test('reconnecting swaps the address and token without touching the entry', async t => {
  const f = await fixture(t);
  await writeJson(join(f.root, 'hub.json'), {
    machines: [{ id: 'a1', name: '书房那台', url: 'http://127.0.0.1:1', token: 'old', addedAt: 1 }],
  });
  // Target is unreachable: pairing fails but the record must not be deleted or corrupted.
  const bad = await f.call('/api/hub/reconnect', { id: 'a1', url: 'http://127.0.0.1:1', code: '123' });
  assert.equal(bad.value.error, 'HUB_UNREACHABLE');
  const [machine] = (await f.call('/api/hub')).value.machines;
  assert.equal(machine.url, 'http://127.0.0.1:1');
});

test('hub reconnect pairs through a live target and immediately probes it online', async t => {
  const targetRoot = await mkdtemp(join(tmpdir(), 'pupu-hub-target-'));
  t.after(() => rm(targetRoot, { recursive: true, force: true }));
  const target = new RemoteBridge({ root: targetRoot, port: 0, available: () => true, folders: () => [], revision: () => null, dispatch: () => undefined });
  await target.listen(); await target.enable();
  t.after(() => target.close());
  const pair = target.pairing();
  const f = await fixture(t);
  await writeJson(join(f.root, 'hub.json'), {
    machines: [{ id: 'a1', name: '书房那台', url: 'http://127.0.0.1:1', token: 'old', addedAt: 1 }],
  });
  const base = `http://127.0.0.1:${target.port}`;
  const result = await f.call('/api/hub/reconnect', { id: 'a1', url: base + '/', code: pair.code });
  assert.equal(result.status, 200);
  assert.equal(target.devices.size, 1);
  const saved = JSON.parse(await readFile(join(f.root, 'hub.json'), 'utf8'));
  assert.equal(saved.machines[0].url, base);
  assert.notEqual(saved.machines[0].token, 'old');
  const hub = (await f.call('/api/hub')).value.machines[0];
  assert.equal(hub.online, true);
  assert.equal(hub.needsPair, false);
});

test('pairing finds pupu_remote even when Cloudflare sends its own cookie first', async t => {
  const server = createServer((req, res) => {
    res.setHeader('Set-Cookie', ['__cf_bm=fixture-first; Path=/; HttpOnly', 'pupu_remote=fixture-token; Path=/; HttpOnly; Secure']);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ csrf: 'fixture-csrf' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const f = await fixture(t);
  const base = `http://127.0.0.1:${server.address().port}`;
  const paired = await f.bridge.pairWith(base, '123456789012');
  assert.deepEqual(paired, { token: 'fixture-token', csrf: 'fixture-csrf' });
});

test('hub external requests follow macOS system proxy settings', () => {
  const scutil = `<dictionary> {
  ExceptionsList : <array> {
    0 : 192.168.0.0/16
  }
  HTTPEnable : 1
  HTTPPort : 1082
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 1082
  HTTPSProxy : 127.0.0.1
}`;
  assert.equal(parseSystemProxy(scutil), 'http://127.0.0.1:1082');
  assert.equal(parseSystemProxy('HTTPEnable : 0\nHTTPSEnable : 0'), null);
  assert.equal(parseSystemProxy('HTTPSEnable : 1\nHTTPSProxy : 127.0.0.1\nHTTPSPort : 7890'), 'http://127.0.0.1:7890');
  assert.equal(shouldUseProxy('https://abc.trycloudflare.com/api/pair'), true);
  assert.equal(shouldUseProxy('http://127.0.0.1:39431/api/hub'), false);
  assert.equal(shouldUseProxy('http://192.168.1.5:39431'), false);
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

test('pairing explains unreachable quick links, timeouts, throttling and invalid codes separately',async()=>{
  const bridge=new RemoteBridge({});
  const run=request=>bridge.pairWith('https://test.trycloudflare.com','fixture',request);
  for (const [expected,reply] of [
    ['HUB_TUNNEL_UNREACHABLE',()=>new Response('Origin DNS error',{status:530})],
    ['HUB_TUNNEL_UNREACHABLE',()=>{throw new TypeError('fetch failed');}],
    ['HUB_TUNNEL_UNREACHABLE',()=>new Response('Access denied',{status:403})],
    ['HUB_TIMEOUT',()=>{throw new DOMException('timeout','TimeoutError');}],
    ['HUB_PAIR_RATE_LIMIT',()=>new Response(null,{status:429})],
    ['HUB_PAIR_FAILED',()=>Response.json({error:'PAIR_CODE_INVALID'},{status:403})],
  ]) await assert.rejects(run(async(url,init)=>{
    assert.equal(init.redirect,'manual');
    return reply();
  }),e=>e.message===expected && !!e.hubHint && !e.hubHint.includes('fixture'));
});
