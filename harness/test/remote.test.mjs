import { Scheduler } from '../scheduler/scheduler.mjs';
import { ScheduledExecution, digest } from '../scheduler/scheduled-execution.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { RemoteBridge } from '../remote/remote.mjs';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';

async function fixture(t, tasks) {
  const calls = [];
  const bridge = new RemoteBridge({ tasks, port: 0, available: () => true, folders: () => ['/fixture/project'], revision: id => id === 'fixture-session' ? '10:20' : null, dispatch: (request, query) => { calls.push({ request, query, context: bridge.context.getStore() }); return query ? { items: [] } : undefined; } });
  const info = await bridge.enable();
  t.after(() => bridge.disable());
  const base = info.localURL;
  let cookie = '', csrf = '';
  const request = async (path, body, headers = {}) => {
    return new Promise((resolve, reject) => {
      const req = httpRequest(base + path, { headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: base, 'X-Pupu-CSRF': csrf }), Cookie: cookie, ...headers }, method: body === undefined ? 'GET' : 'POST' }, response => {
        let text = ''; response.setEncoding('utf8'); response.on('data', chunk => text += chunk);
        response.on('end', () => resolve({ response: { status: response.statusCode, headers: { get: name => { const value = response.headers[name.toLowerCase()]; return Array.isArray(value) ? value[0] : value; } } }, value: JSON.parse(text) }));
      });
      req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  };
  const pair = async (code, lifetime) => {
    const { response, value } = await request('/api/pair', { code, ...(lifetime === undefined ? {} : { lifetime }) });
    cookie = response.headers.get('set-cookie')?.split(';')[0] || ''; csrf = value.csrf || ''; return { response, value };
  };
  return { bridge, base, calls, request, pair, info, setAuth: (c, s) => { cookie = c; csrf = s; }, auth: () => ({ cookie, csrf }) };
}

test('remote disabled by default; single-use pairing, private cookies, strict origins and host', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/state')).response.status, 401);
  assert.equal((await f.request('/api/pair', { code: f.info.code }, { Origin: 'https://attacker.invalid' })).response.status, 403);
  const result = await f.pair(f.info.code);
  assert.equal(result.response.status, 200);
  assert.match(result.response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const saved = f.auth();
  assert.equal((await f.request('/api/pair', { code: f.info.code })).response.status, 403);
  assert.equal((await f.request('/api/query', { method: 'list_sessions' }, { 'X-Pupu-CSRF': 'wrong' })).response.status, 403);
  assert.equal((await f.request('/api/state', undefined, { Host: 'attacker.invalid' })).response.status, 403);
  f.setAuth(saved.cookie, saved.csrf);
  assert.equal((await f.request('/api/query', { method: 'init', apiKey: 'never' })).response.status, 400);
  assert.equal(f.calls.length, 0);
  const state = await f.request('/api/state'); assert.deepEqual(state.value.folders, ['/fixture/project']);
});

test('reconnect and duplicate requests never execute twice; conflicts reject; private host events stay local', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  const body = { requestId: 'test_request_00001', sessionId: 'fixture-session', message: 'edit fixture' };
  const first = (await f.request('/api/send', body)).value;
  assert.match(first.runId, /^remote_/); assert.equal(f.calls.length, 1);
  assert.equal((await f.request('/api/send', body)).value.duplicate, true); assert.equal(f.calls.length, 1);
  assert.equal((await f.request('/api/send', { ...body, message: 'different' })).response.status, 409);
  assert.ok(f.calls[0].context);
  f.bridge.publish({ hostId: 1, method: 'fileOp', args: { secret: 'never' } });
  f.bridge.publish({ id: first.runId, delta: 'hello' });
  f.bridge.publish({ id: first.runId, result: { text: 'done', apiKey: 'never' } });
  const state = (await f.request('/api/state')).value;
  assert.equal(state.events.length, 2); assert.equal(state.active.length, 0); assert.equal(JSON.stringify(state).includes('never'), false);
  assert.equal((await f.request('/api/send', body)).value.duplicate, true);
  assert.equal(f.calls.length, 1);
});

test('approvals bound to device, immutable payload, live context and selected window; consume exactly once', async t => {
  const f = await fixture(t); await f.pair(f.info.code); const auth1 = f.auth();
  const first = (await f.request('/api/send', { requestId: 'test_request_00002', sessionId: 'fixture-session', message: 'inspect fixture' })).value;
  const context = f.calls[0].context;
  const pending = f.bridge.prompt({ context, title: 'Confirm command', detail: 'exact immutable script', windows: [{ windowId: 12, title: 'Fixture' }] });
  const card = (await f.request('/api/state')).value.approvals[0];
  assert.equal(card.context, undefined); assert.equal(card.detail, 'exact immutable script');
  await f.pair(f.bridge.pairing().code);
  assert.equal((await f.request('/api/state')).value.approvals.length, 0);
  assert.equal((await f.request('/api/approval', { id: card.id, approved: true, windowId: 12 })).response.status, 409);
  f.setAuth(auth1.cookie, auth1.csrf);
  assert.equal((await f.request('/api/approval', { id: card.id, approved: true, windowId: 99 })).response.status, 400);
  assert.equal((await f.request('/api/approval', { id: card.id, approved: true, windowId: 12, detail: 'changed' })).response.status, 200);
  assert.deepEqual(await pending, { approved: true, windowId: 12 });
  assert.equal((await f.request('/api/approval', { id: card.id, approved: true, windowId: 12 })).response.status, 409);
  assert.equal(first.runId, card.runId);
});

test('state reports a durable revision only for a valid session id', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  assert.deepEqual((await f.request('/api/state?session=fixture-session')).value.session, { id: 'fixture-session', revision: '10:20' });
  assert.deepEqual((await f.request('/api/state?session=missing-session')).value.session, { id: 'missing-session', revision: null });
  assert.equal((await f.request('/api/state?session=../etc/passwd')).value.session, null);
  assert.equal((await f.request('/api/state')).value.session, null);
});

test('phone may only trust a folder the Mac offers, and cancelling never carries trust', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  await f.request('/api/send', { requestId: 'test_request_00020', sessionId: 'fixture-session', message: 'fixture' });
  const context = f.calls[0].context;
  const plain = f.bridge.prompt({ context, title: 'Desktop window', detail: 'choose a window', windows: [{ windowId: 3, title: 'A' }] });
  const plainCard = (await f.request('/api/state')).value.approvals[0];
  assert.equal(plainCard.folder, '');
  assert.equal(plainCard.canTrust, false);
  assert.equal((await f.request('/api/approval', { id: plainCard.id, approved: true, trust: true, windowId: 3 })).response.status, 400);
  // A rejected answer leaves the prompt pending; the phone can still answer it plainly.
  assert.equal((await f.request('/api/approval', { id: plainCard.id, approved: true, windowId: 3 })).response.status, 200);
  const plainAnswer = await plain;
  assert.equal(plainAnswer.approved, true);
  assert.equal(plainAnswer.trust, undefined);
  const wide = f.bridge.prompt({ context, title: 'Run command', detail: 'git status', folder: '/fixture/project', canTrust: true });
  const wideCard = (await f.request('/api/state')).value.approvals[0];
  assert.equal(wideCard.folder, '/fixture/project');
  assert.equal(wideCard.canTrust, true);
  assert.equal((await f.request('/api/approval', { id: wideCard.id, approved: true, trust: true })).response.status, 200);
  const wideAnswer = await wide;
  assert.equal(wideAnswer.approved, true);
  assert.equal(wideAnswer.trust, true);
  const again = f.bridge.prompt({ context, title: 'Run command', detail: 'git fetch', folder: '/fixture/project', canTrust: true });
  const againCard = (await f.request('/api/state')).value.approvals[0];
  assert.equal((await f.request('/api/approval', { id: againCard.id, approved: false, trust: true })).response.status, 200);
  const againAnswer = await again;
  assert.equal(againAnswer.approved, false);
  assert.equal(againAnswer.trust, undefined);
  // A folder that is not absolute is not trustable, and never reaches the card.
  f.bridge.prompt({ context, title: 'Run command', detail: 'pwd', folder: 'relative/path', canTrust: true }).catch(() => {});
  const relativeCard = (await f.request('/api/state')).value.approvals[0];
  assert.equal(relativeCard.folder, '');
  assert.equal(relativeCard.canTrust, false);
  // The last prompt is never answered in this test; drop it so the fixture teardown is quick.
  await f.request('/api/stop', { runId: (await f.request('/api/state')).value.active[0] });
});

test('stop, local cancellation and revocation invalidate outstanding approvals and reject subsequent host requests', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  const run = (await f.request('/api/send', { requestId: 'test_request_00003', sessionId: 'fixture-session', message: 'fixture' })).value;
  const context = f.calls[0].context;
  const pending = f.bridge.prompt({ context, title: 'Pending', detail: 'write fixture only' });
  await f.request('/api/stop', { runId: run.runId });
  assert.deepEqual(await pending, { approved: false });
  assert.equal(f.calls.at(-1).request.method, 'abort');
  assert.throws(() => f.bridge.context.run(context, () => f.bridge.hostArgs({})), /REMOTE_AUTH_EXPIRED/);
  await assert.rejects(f.bridge.prompt({ context }), /REMOTE_AUTH_EXPIRED/);
  await f.bridge.revoke(); assert.equal((await f.request('/api/state')).response.status, 401);
});

test('global pairing rate limit cannot be reset by a new connection or forwarded IP', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 5; i++) assert.equal((await f.request('/api/pair', { code: 'bad' }, { 'X-Forwarded-For': `192.0.2.${i}` })).response.status, 403);
  assert.equal((await f.request('/api/pair', { code: f.info.code })).response.status, 429);
});

test('exact public origin has secure cookie; no forwarded-host trust; secret pair code never in remote state', async t => {
  const f = await fixture(t); f.bridge.setURL('https://fixture.example');
  const { response, value } = await f.request('/api/pair', { code: f.info.code }, { Host: 'fixture.example', Origin: 'https://fixture.example' });
  assert.equal(response.status, 200); assert.match(response.headers.get('set-cookie'), /; Secure/);
  f.setAuth(response.headers.get('set-cookie').split(';')[0], value.csrf);
  const state = (await f.request('/api/state', undefined, { Host: 'fixture.example' })).value;
  assert.equal(state.code, undefined); assert.equal(state.localURL, undefined);
  assert.throws(() => f.bridge.setURL('https://user:secret@fixture.example/'), /INVALID_PUBLIC_URL/);
});

test('async context survives the serialized agent queue without leaking into local work', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  let queue = Promise.resolve(); let seen;
  f.bridge.dispatch = request => { queue = queue.then(async () => { await delay(5); seen = f.bridge.hostArgs({ command: 'fixture' }); f.bridge.publish({ id: request.id, result: { text: 'done' } }); }); };
  await f.request('/api/send', { requestId: 'test_request_00004', sessionId: 'fixture-session', message: 'fixture' });
  await queue; assert.ok(seen._remoteContext); assert.deepEqual(f.bridge.hostArgs({ local: true }), { local: true });
});

test('persisted admission is never dispatched again after restart; only cookie hashes are stored', async t => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'pupu-remote-'));
  const f = await fixture(t); f.bridge.root = root; await f.pair(f.info.code); const auth = f.auth();
  const body = { requestId: 'persistent_request_01', sessionId: 'fixture-session', message: 'private-fixture-message' };
  const first = (await f.request('/api/send', body)).value; assert.equal(f.calls.length, 1);
  const saved = await readFile(join(root, 'remote-access.json'), 'utf8');
  assert.equal(saved.includes(auth.cookie.split('=')[1]), false); assert.equal(saved.includes(body.message), false);
  const calls = [];
  const restored = new RemoteBridge({ root, port: 0, available: () => true, folders: () => [], dispatch: r => calls.push(r) });
  t.after(() => restored.disable()); await restored.restore();
  const response = await fetch(restored.status().localURL + '/api/send', { method: 'POST', headers: { Origin: restored.status().localURL, Cookie: auth.cookie, 'X-Pupu-CSRF': auth.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await response.json()).runId, first.runId); assert.equal(calls.length, 0);
  assert.equal(restored.contexts.size, 0);
  assert.equal(restored.status().devices[0].expires, null);
  t.after(() => rm(root, { recursive: true, force: true }));
});

test('expiry rejects codes, devices and late approvals', async t => {
  const f = await fixture(t); let now = Date.now(); f.bridge.clock = () => now;
  now += 300001; assert.equal((await f.pair(f.info.code)).response.status, 403);
  await f.pair(f.bridge.pairing().code, '24h');
  await f.request('/api/send', { requestId: 'expiry_request_0001', sessionId: 'fixture-session', message: 'fixture' });
  const pending = f.bridge.prompt({ context: f.calls[0].context, title: 'fixture', detail: '' });
  const card = (await f.request('/api/state')).value.approvals[0];
  now += 240001; assert.equal((await f.request('/api/approval', { id: card.id, approved: true })).response.status, 409);
  f.bridge.cancelActive(); assert.deepEqual(await pending, { approved: false });
  now += 86400001; assert.equal((await f.request('/api/state')).response.status, 401);
});

test('mobile history asks for one page at a time instead of the whole conversation', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  const messages = Array.from({ length: 150 }, (_, i) => ({ id: String(i), role: 'assistant', text: `fixture ${i}` }));
  let reads = 0;
  // The window goes to the reader, not applied over its answer: a fixture that returns everything
  // and lets the bridge slice would prove nothing — that is the shape this replaced.
  const asked = [];
  f.bridge.dispatch = (request, query) => {
    assert.equal(query, true); assert.equal(request.activate, false);
    asked.push({ limit: request.limit, before: request.before });
    reads++;
    const total = messages.length;
    const end = request.before == null ? total : Math.min(request.before, total);
    const start = Math.max(0, end - request.limit);
    return { id: 'fixture-session', messages: messages.slice(start, end), total };
  };
  const query = before => f.request('/api/query', { method: 'open_session', sessionId: 'fixture-session', ...(before === undefined ? {} : { before }) });
  const first = (await query()).value; assert.equal(first.messages.length, 60); assert.equal(first.messages[0].id, '90'); assert.equal(first.nextBefore, 90);
  const second = (await query(first.nextBefore)).value; assert.equal(second.messages[0].id, '30'); assert.equal(second.nextBefore, 30);
  const third = (await query(second.nextBefore)).value; assert.equal(third.messages.length, 30); assert.equal(third.nextBefore, null);
  assert.deepEqual(asked, [{ limit: 60, before: undefined }, { limit: 60, before: 90 }, { limit: 60, before: 30 }]);
  assert.equal((await query(-1)).response.status, 400); assert.equal(reads, 3);
});

test('a reader that answers with everything is still paged, not truncated silently', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  const messages = Array.from({ length: 90 }, (_, i) => ({ id: String(i), role: 'assistant', text: `fixture ${i}` }));
  // No total and no window: the oldest shape. The bridge must not claim there is less than there is.
  f.bridge.dispatch = () => ({ id: 'fixture-session', messages });
  const value = (await f.request('/api/query', { method: 'open_session', sessionId: 'fixture-session' })).value;
  assert.equal(value.messages.length, 90);
  assert.equal(value.total, 90);
  assert.equal(value.nextBefore, null);
});

// The key question: does the phone half (window params) match the reading half (real session file)?
// Walk history.open page by page: no gaps, duplicates or skips.
test('paging back over a real session reaches every message exactly once', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-remote-window-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = SessionManager.create(root, join(root, 'sessions'));
  const count = 130;
  for (let i = 0; i < count; i += 1) {
    manager.appendMessage({ role: i % 2 ? 'assistant' : 'user', content: `第${i}条`, timestamp: Date.now() });
  }
  const history = new SessionHistory(root);
  const { items } = await history.inventory();
  const id = items[0].id;
  const f = await fixture(t); await f.pair(f.info.code);
  // Same dispatch as server.mjs: the window is passed straight to the reader.
  f.bridge.dispatch = (request, query) => query
    ? history.open(request.sessionId, false, request.limit ? { limit: request.limit, before: request.before } : null)
    : undefined;
  const seen = [];
  let before;
  let pages = 0;
  for (let guard = 0; guard < 20; guard += 1) {
    const value = (await f.request('/api/query', { method: 'open_session', sessionId: id, ...(before === undefined ? {} : { before }) })).value;
    // First page must be 60, not the whole thing: otherwise returning all 130 would pass.
    if (pages === 0) assert.equal(value.messages.length, 60, '一页就是 60 条');
    pages += 1;
    seen.unshift(...value.messages.map(m => m.text));
    if (value.nextBefore === null) break;
    before = value.nextBefore;
  }
  assert.equal(pages, 3, '130 条分三页：60 + 60 + 10');
  assert.equal(seen.length, count, '一条不多、一条不少');
  assert.deepEqual(seen, Array.from({ length: count }, (_, i) => `第${i}条`), '顺序也必须是原来的');
});


test('pairing defaults to permanent; 24-hour expiry stays absolute, validation and revoke apply to both', async t => {
  const f = await fixture(t);
  let now = 1700000000000; f.bridge.clock = () => now;
  let code = f.bridge.pairing().code;
  assert.equal((await f.request('/api/pair', { code, lifetime: 'invalid' })).response.status, 400);
  const permanent = await f.pair(code);
  assert.match(permanent.response.headers.get('set-cookie'), /Max-Age=34560000/);
  const permanentAuth = f.auth(); const permanentId = f.bridge.status().devices[0].id;
  assert.equal(f.bridge.status().devices[0].expires, null);
  const temporary = await f.pair(f.bridge.pairing().code, '24h');
  assert.match(temporary.response.headers.get('set-cookie'), /Max-Age=86400/);
  const temporaryAuth = f.auth();
  now += 86399000;
  assert.equal((await f.request('/api/state')).response.status, 200);
  now += 1001;
  assert.equal((await f.request('/api/state')).response.status, 401);
  f.setAuth(permanentAuth.cookie, permanentAuth.csrf);
  now += 10 * 365 * 86400000;
  assert.equal((await f.request('/api/state')).response.status, 200);
  assert.ok(f.bridge.deviceById(permanentId));
  await f.bridge.revoke(permanentId);
  assert.equal((await f.request('/api/state')).response.status, 401);
  f.setAuth(temporaryAuth.cookie, temporaryAuth.csrf);
  assert.equal((await f.request('/api/state')).response.status, 401);
});

test('public icon metadata serves approved app artwork before pairing; private APIs stay gated', async t => {
  const f = await fixture(t);
  const html = await (await fetch(f.base + '/')).text();
  assert.match(html, /rel="icon"[^>]+href="\/favicon-32.png"/);
  assert.match(html, /rel="apple-touch-icon"[^>]+href="\/apple-touch-icon.png"/);
  assert.match(html, /name="apple-mobile-web-app-title" content="Pupu"/);
  assert.match(html, /rel="manifest" href="\/manifest.webmanifest"/);
  const response = await fetch(f.base + '/manifest.webmanifest');
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /application\/manifest\+json/);
  const manifest = await response.json();
  assert.equal(manifest.name, 'Pupu'); assert.equal(manifest.short_name, 'Pupu');
  assert.equal(manifest.start_url, '/'); assert.equal(manifest.display, 'standalone');
  for (const icon of [...manifest.icons, { src: '/apple-touch-icon.png', sizes: '256x256' }, { src: '/favicon-32.png', sizes: '32x32' }]) {
    const r = await fetch(f.base + icon.src);
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
    const bytes = Buffer.from(await r.arrayBuffer());
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes);
  }
  const ico = await fetch(f.base + '/favicon.ico');
  assert.equal(ico.headers.get('content-type'), 'image/vnd.microsoft.icon');
  assert.deepEqual([...new Uint8Array(await ico.arrayBuffer()).slice(0, 6)], [0, 0, 1, 0, 1, 0]);
  assert.equal((await fetch(f.base + '/api/state')).status, 401);
  assert.equal((await fetch(f.base + '/model.json')).status, 401);
});

test('phone can select native exact-operation trust without widening the offered scope', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  await f.request('/api/send', { requestId: 'test_request_trust01', sessionId: 'fixture-session', message: 'fixture' });
  const context = f.calls[0].context;
  const pending = f.bridge.prompt({ context, title: 'Host command', detail: 'Exact script and cwd', canTrust: true, trustLabel: 'Always allow this operation', trustScope: 'Exact command and cwd only' });
  const card = (await f.request('/api/state')).value.approvals[0];
  assert.equal(card.folder, ''); assert.equal(card.canTrust, true);
  assert.equal(card.trustScope, 'Exact command and cwd only');
  assert.equal((await f.request('/api/approval', { id: card.id, approved: true, trust: true, command: 'different', scope: '*' })).response.status, 200);
  assert.deepEqual(await pending, { approved: true, windowId: undefined, trust: true });
  const cancelled = f.bridge.prompt({ context, title: 'Computer action', detail: 'Fixture', canTrust: true, trustLabel: 'Always allow' });
  const next = (await f.request('/api/state')).value.approvals[0];
  await f.request('/api/approval', { id: next.id, approved: false, trust: true });
  assert.deepEqual(await cancelled, { approved: false, windowId: undefined });
});

test('permission management requires pairing and CSRF, only lists or revokes native grants', async t => {
  const f = await fixture(t);
  const calls = [];
  f.bridge.host = async (method, args) => {
    assert.ok(f.bridge.context.getStore());
    calls.push({ method, args });
    return args.action === 'list' ? [{ id: 'a'.repeat(64), label: 'Fixture' }] : [];
  };
  assert.equal((await f.request('/api/permissions', { action: 'list' })).response.status, 401);
  await f.pair(f.info.code);
  assert.equal((await f.request('/api/permissions', { action: 'list' }, { 'X-Pupu-CSRF': 'invalid' })).response.status, 403);
  const listing = await f.request('/api/permissions', { action: 'list' });
  assert.equal(listing.value.items[0].label, 'Fixture');
  assert.equal(f.bridge.contexts.size, 0);
  assert.equal((await f.request('/api/permissions', { action: 'grant', scope: '*' })).response.status, 400);
  assert.equal((await f.request('/api/permissions', { action: 'revoke', id: '../bad' })).response.status, 400);
  assert.equal((await f.request('/api/permissions', { action: 'revoke', id: 'a'.repeat(64) })).response.status, 200);
  assert.deepEqual(calls.map(c => c.args.action), ['list', 'revoke']);
  assert.ok(calls.every(c => c.method === 'operationTrust'));
  assert.equal(f.bridge.contexts.size, 0);
});

test('ability center requires pairing and CSRF, passes only switch fields, and returns honest conflicts', async t => {
  const f = await fixture(t); const calls = [];
  f.bridge.abilities = async body => { calls.push(body); if (body.action === 'set') throw Error('ABILITY_BUSY'); return { revision: 0, items: [] }; };
  assert.equal((await f.request('/api/abilities', { action: 'list' })).response.status, 401);
  await f.pair(f.info.code);
  assert.equal((await f.request('/api/abilities', { action: 'set' }, { 'X-Pupu-CSRF': 'wrong' })).response.status, 403);
  assert.equal(calls.length, 0);
  const list = await f.request('/api/abilities', { action: 'list', command: 'must-not-forward', id: 'not-an-rpc-id' });
  assert.equal(list.response.status, 200);
  assert.equal(calls[0].command, undefined); assert.equal(calls[0].id, undefined);
  const busy = await f.request('/api/abilities', { action: 'set', abilityId: 'commands', enabled: false, revision: 0, confirmImpact: true });
  assert.equal(busy.response.status, 409); assert.equal(busy.value.error, 'ABILITY_BUSY');
  assert.equal(calls[1].abilityId, 'commands');
});

test('phone sees the native folder-group scope and cannot expand its roots', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  await f.request('/api/send', { requestId: 'test_request_group01', sessionId: 'fixture-session', message: 'fixture' });
  const context = f.calls[0].context;
  const scope = 'Selected roots:\n/fixture/a\n/fixture/b\nNew roots are not included.';
  const pending = f.bridge.prompt({ context, title: 'Host command', detail: 'Fixture command', canTrust: true,
    trustLabel: 'Always allow these 2 folders', trustScope: scope });
  const card = (await f.request('/api/state')).value.approvals[0];
  assert.equal(card.trustScope, scope); assert.equal(card.trustLabel, 'Always allow these 2 folders');
  await f.request('/api/approval', { id: card.id, approved: true, trust: true, roots: ['/'], trustScope: 'Everything' });
  assert.deepEqual(await pending, { approved: true, windowId: undefined, trust: true });
});

test('phone locale reaches only its own native approval context and does not alter retry identity', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  const body = { requestId: 'test_request_locale01', sessionId: 'fixture-session', message: 'PUBLIC message', locale: 'es-MX' };
  assert.equal((await f.request('/api/send', body)).response.status, 202);
  assert.equal(f.calls[0].request.locale, 'es');
  const args = f.bridge.context.run(f.calls[0].context, () => f.bridge.hostArgs({ requestId: 'fixture' }));
  assert.equal(args._locale, 'es');
  assert.equal(f.bridge.hostArgs({ requestId: 'other' })._locale, undefined);
  const replay = await f.request('/api/send', { ...body, locale: 'ja-JP' });
  assert.equal(replay.value.duplicate, true);
  assert.equal(f.calls.length, 1);
});

test('scheduled approvals use an explicit paired-device binding, offered windows, and durable single-use decisions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-remote-task-')); t.after(() => rm(root, { recursive: true, force: true }));
  const tasks = new Scheduler(root); await tasks.init();
  const task = await tasks.create({ kind: 'action', title: 'PUBLIC', text: 'PUBLIC', dueAt: new Date().toISOString() });
  const runtime = new ScheduledExecution(task, () => tasks.save());
  await assert.rejects(runtime.host('desktopSelectWindow', {}, async () => ({ taskDeferred: { scopeKey: digest('PUBLIC'), title: 'PUBLIC', detail: 'PUBLIC', windows: [{ windowId: 7 }, { windowId: 8 }], canTrust: false } })));
  task.status = 'waiting_approval'; await tasks.save(); const p = task.execution.pending;
  const f = await fixture(t, tasks); await f.pair(f.info.code);
  let state = (await f.request('/api/state')).value;
  assert.equal(state.scheduledTasks[0].approval, null);
  const decision = { taskId: task.id, approvalId: p.id, version: p.version, approved: true, windowId: 7 };
  assert.equal((await f.request('/api/task', { action: 'decide', decision })).response.status, 400);
  assert.equal((await f.request('/api/task', { action: 'bind', taskId: task.id })).response.status, 200);
  state = (await f.request('/api/state')).value; assert.equal(state.scheduledTasks[0].approval.id, p.id);
  assert.equal((await f.request('/api/task', { action: 'decide', decision: { ...decision, windowId: 9 } })).response.status, 400);
  assert.equal((await f.request('/api/task', { action: 'decide', decision: { ...decision, version: 'forged' } })).response.status, 400);
  assert.equal((await f.request('/api/task', { action: 'decide', decision })).response.status, 200);
  assert.equal((await f.request('/api/task', { action: 'decide', decision })).response.status, 400);
  await f.bridge.revoke(); assert.equal((await f.request('/api/task', { action: 'decide', decision })).response.status, 401);
});

// Phone images: not in the message list, fetched by session + message + index;
// same auth gate.
test('a picture is fetched by message id, and only for a paired device', async t => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const seen = [];
  const bridge = new RemoteBridge({ port: 0, available: () => true, folders: () => [], revision: () => null, dispatch: (request, query) => {
    seen.push(request.method);
    if (request.method === 'message_image') {
      if (request.sessionId !== 's1' || request.messageId !== 'm1') throw new Error('IMAGE_NOT_FOUND');
      return { mimeType: 'image/png', data: png };
    }
    return query ? { items: [] } : undefined;
  } });
  const info = await bridge.enable();
  t.after(() => bridge.disable());
  const base = info.localURL;
  let cookie = '', csrf = '';
  const raw = path => new Promise((resolve, reject) => {
    const req = httpRequest(base + path, { headers: { Cookie: cookie } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, type: response.headers['content-type'], cache: response.headers['cache-control'], body: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.end();
  });
  // Unpaired: not even bytes.
  assert.equal((await raw('/api/image?sessionId=s1&messageId=m1')).status, 401);
  const paired = await new Promise((resolve, reject) => {
    const req = httpRequest(base + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base } }, response => {
      let text = ''; response.setEncoding('utf8'); response.on('data', c => text += c);
      response.on('end', () => resolve({ cookie: response.headers['set-cookie'][0].split(';')[0], csrf: JSON.parse(text).csrf }));
    });
    req.on('error', reject); req.end(JSON.stringify({ code: info.code }));
  });
  cookie = paired.cookie; csrf = paired.csrf;
  const hit = await raw('/api/image?sessionId=s1&messageId=m1&index=0');
  assert.equal(hit.status, 200);
  assert.equal(hit.type, 'image/png', '取回来必须是图本身，不是 base64 文本');
  assert.equal(hit.body.toString('base64'), png, '字节要和写进去那张一模一样');
  assert.match(hit.cache, /max-age=31536000/, '图跟着消息走，可以长久缓存');
  // Missing -> 404, no detail in the body.
  assert.equal((await raw('/api/image?sessionId=s1&messageId=nope')).status, 404);
  // Ids are shape-checked only; can't form a path or reach the backend.
  seen.length = 0;
  assert.equal((await raw('/api/image?sessionId=../etc&messageId=m1')).status, 404);
  assert.equal((await raw('/api/image?sessionId=s1&messageId=m1&index=9')).status, 404);
  assert.deepEqual(seen, [], '形状不对就不该走到读盘');
});

// Phone-sent images ride the message itself into the same Mac attachment channel;
// this checks transport only (shape, size, identity).
test('a picture from the phone travels with the message, and changes its identity', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  const picture = { name: 'shot.png', mime: 'image/png', bytesBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };
  const send = body => f.request('/api/send', { requestId: 'picture_request_0001', sessionId: 'fixture-session', ...body });
  // Images without text count as a message; wrong shape rejects the whole thing.
  assert.equal((await send({ attachments: [{ ...picture, mime: 'application/zip' }] })).response.status, 400);
  assert.equal((await send({ attachments: [{ ...picture, bytesBase64: 'not base64!!' }] })).response.status, 400);
  assert.equal((await send({ attachments: [1, 2, 3, 4, 5, 6] })).response.status, 400);
  assert.equal(f.calls.length, 0, '形状不对就不该派发');
  for (const [name, mime, size, expected] of [
    ['large.txt', 'text/plain', 256 * 1024 + 1, 413],
    ['invalid.pdf', 'application/pdf', 32, 400],
  ]) {
    const bytesBase64 = Buffer.alloc(size, 65).toString('base64');
    assert.equal((await send({ attachments: [{ name, mime, bytesBase64 }] })).response.status, expected);
  }
  assert.equal(f.calls.length, 0);
  const first = await send({ attachments: [picture] });
  assert.equal(first.response.status, 202);
  assert.deepEqual(f.calls[0].request.attachments, [{ name: 'shot.png', mime: 'image/png', bytesBase64: picture.bytesBase64 }]);
  assert.equal(f.calls[0].request.message, '');
  // Same text with a different image is another request — not a replay.
  const other = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AARAAJ/wH0mB0AAAAASUVORK5CYII=';
  f.bridge.operations.forEach(op => { op.ended = true; });
  const second = await send({ attachments: [{ ...picture, bytesBase64: other }] });
  assert.equal(second.response.status, 409);
  assert.equal(second.value.error, 'REQUEST_ID_CONFLICT');
});

test('the upload cap is a picture cap, not a hole in the text limit', async t => {
  const f = await fixture(t); await f.pair(f.info.code);
  // Text limit stays 30000: reading more does not mean accepting everything.
  const long = '一'.repeat(30001);
  assert.equal((await f.request('/api/send', { requestId: 'picture_request_0002', sessionId: 'fixture-session', message: long })).response.status, 400);
  // Reject a single image over 10MB and a total over 20MB.
  const huge = { name: 'huge.png', mime: 'image/png', bytesBase64: Buffer.alloc(11 * 1024 * 1024).toString('base64') };
  const over = await f.request('/api/send', { requestId: 'picture_request_0003', sessionId: 'fixture-session', attachments: [huge] });
  assert.equal(over.response.status, 413);
  assert.equal(over.value.error, 'ATTACHMENT_TOO_LARGE');
  assert.equal(f.calls.length, 0);
});

test('run metrics belong to the initiating device and never expose private drafts or helper prompts', async t => {
  const f = await fixture(t);
  await f.pair(f.info.code);
  const owner = f.auth();
  const { runId } = (await f.request('/api/send', {
    requestId: 'progress_request_001', message: 'fixture', sessionId: 's',
  })).value;
  f.bridge.publish({ id: runId, thinking: 'private-draft' });
  f.bridge.publish({ id: runId, thinking: { phase: 'done', round: 1, total: 3, seconds: 5, extra: 'private-draft' } });
  f.bridge.publish({ id: runId, thinking: { phase: 'running', round: 2, total: 3 } });
  f.bridge.publish({ id: runId, helper: ['private-helper'] });
  const state = (await f.request('/api/state')).value;
  assert.equal(state.progress.round, 2);
  assert.equal(state.progress.timings['1'], 5);
  assert.equal(state.progress.helpers, 1);
  assert.doesNotMatch(JSON.stringify(state), /private-/);
  await f.pair(f.bridge.pairing().code);
  const other = (await f.request('/api/state')).value;
  assert.equal(other.progress, null);
  assert.equal(other.busySource, 'remote');
  assert.equal(other.available, false);
  f.setAuth(owner.cookie, owner.csrf);
  f.bridge.publish({ id: runId, result: { text: 'done' } });
  assert.equal((await f.request('/api/state')).value.progress, null);
});

test('stored reasoning follows the Mac preference on each history read', async t => {
  const f = await fixture(t);
  await f.pair(f.info.code);
  f.bridge.dispatch = () => ({ messages: [{ role: 'assistant', text: 'answer', reasoning: 'saved note' }] });
  const read = async () => (await f.request('/api/query', { method: 'open_session', sessionId: 's' })).value.messages[0];
  assert.equal((await read()).reasoning, undefined);
  f.bridge.showReasoning = () => true;
  assert.equal((await read()).reasoning, 'saved note');
  f.bridge.showReasoning = () => false;
  assert.equal((await read()).reasoning, undefined);
});

test('task pages keep results, omit private fields and restrict channel changes to pending reminders', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-task-pages-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binding = { channelId: 'wecom', chatKey: 'single:private', userId: 'demo' };
  const tasks = new Scheduler(root, {
    bindings: async () => [binding], findBinding: async (channel, key) => key === binding.chatKey ? binding : null,
  });
  await tasks.init();
  const task = await tasks.create({ kind: 'reminder', title: 'example', text: 'time', dueAt: new Date().toISOString() });
  for (let i = 0; i < 100; i++) tasks.tasks.push({ id: 'past-' + i, status: 'completed', result: 'ok', checkpoint: 'private' });
  tasks.tasks.push({ id: 'zz', status: 'waiting_environment', result: 'retry' });
  const f = await fixture(t, tasks);
  await f.pair(f.info.code);
  const list = async offset => (await f.request('/api/query', { method: 'list_tasks', offset })).value;
  const page = await list(0);
  assert.equal(page.nextOffset, 100);
  assert.equal(page.total, 102);
  assert.doesNotMatch(JSON.stringify(page), /private/);
  const last = await list(100);
  assert.equal(last.items.length, 2);
  assert.equal(last.items[0].result, 'ok');
  assert.equal((await f.request('/api/state')).value.scheduledTasks[0].id, 'zz');
  const edit = { action: 'channel', taskId: task.id, confirmed: true, destination: page.options[1].id };
  assert.equal((await f.request('/api/task', { ...edit, confirmed: false })).response.status, 400);
  assert.equal((await f.request('/api/task', { ...edit, destination: 'unknown' })).response.status, 409);
  assert.equal((await f.request('/api/task', edit)).response.status, 200);
  assert.equal(task.target.chatKey, binding.chatKey);
  task.status = 'completed';
  assert.equal((await f.request('/api/task', { ...edit, destination: page.options[0].id })).value.error, 'TASK_CHANGED');
});

test('space frames are opaque and content requires pairing and CSRF', async t => {
  const f = await fixture(t);
  const request = { method: 'space_bundle', spaceId: 'dashboard' };
  assert.equal((await f.request('/api/query', request)).response.status, 401);
  await f.pair(f.info.code);
  assert.equal((await f.request('/api/query', request, { 'X-Pupu-CSRF': 'invalid' })).response.status, 403);
  assert.equal(f.calls.length, 0);
  const frame = await fetch(f.base + '/space-frame');
  const policy = frame.headers.get('Content-Security-Policy');
  assert.match(policy, /sandbox allow-scripts;/);
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /connect-src blob: data:/);
  assert.doesNotMatch(policy, /allow-same-origin|allow-top-navigation/);
  assert.doesNotMatch(await frame.text(), /pupu_remote|\/api\//);
  const shell = await fetch(f.base + '/');
  assert.match(shell.headers.get('Content-Security-Policy'), /script-src 'self';/);
});

test('fixed origin survives restart and disable; devices and pairing codes do not survive disable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-origin-'));
  const make = () => new RemoteBridge({root, port:0, folders:()=>[], available:()=>true});
  const first = make(), next = make();
  t.after(async () => { first.close(); next.close(); await rm(root,{recursive:true,force:true}); });
  const { code } = await first.enable();
  first.setURL('https://Pupu.Example/');
  await first.persist();
  const origin = 'https://pupu.example';
  for (const invalid of ['http://pupu.example','https://pupu.example/path','https://pupu.example:8443',
    'https://pupu.example/?query','https://name@pupu.example','https://demo.trycloudflare.com','not a URL']) {
    assert.throws(() => first.setURL(invalid), /INVALID_PUBLIC_URL/);
    assert.equal(first.status().publicURL, origin);
  }
  assert.ok(first.status().codeExpires);
  assert.equal(first.status().code, undefined);
  const paired = await fetch(first.status().localURL + '/api/pair', {method:'POST',
    headers:{Origin:first.status().localURL,'Content-Type':'application/json'},body:JSON.stringify({code})});
  assert.equal(paired.status,200);
  assert.equal(first.status().codeExpires,null);
  first.close();
  await next.restore();
  assert.equal(next.status().temporary,false);
  assert.equal(next.status().publicURL,origin);
  assert.equal(next.status().devices.length,1);
  await next.disable();
  const status = await next.enable();
  assert.equal(status.publicURL,origin);
  assert.equal(status.devices.length,0);
  assert.equal(next.setURL('').publicURL,null);
});
