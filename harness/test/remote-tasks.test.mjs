import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request as httpRequest } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteBridge } from '../remote/remote.mjs';

// The web Tasks page must show all scheduled tasks, not only those waiting for you.
async function fixture(t, tasks) {
  const root = await mkdtemp(join(tmpdir(), 'tasks-'));
  const bridge = new RemoteBridge({
    root, port: 0, available: () => true, folders: () => [], revision: () => null,
    dispatch: request => request.method === 'list_memories'
      ? { items: [{ id: 'm1', text: '用户喜欢安静' }] } : undefined,
    tasks,
  });
  const info = await bridge.enable();
  t.after(async () => { await bridge.disable(); await rm(root, { recursive: true, force: true }); });
  const base = info.localURL;
  let cookie = '', csrf = '';
  const post = (path, body) => new Promise((resolve, reject) => {
    const req = httpRequest(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, 'X-Pupu-CSRF': csrf, Cookie: cookie },
    }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, value: JSON.parse(text || '{}'), headers: response.headers }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  const paired = await post('/api/pair', { code: info.code });
  cookie = paired.headers['set-cookie'][0].split(';')[0];
  csrf = paired.value.csrf;
  return post;
}

test('the task list comes from the scheduler, not from the pending shortlist', async t => {
  const seen = [];
  const post = await fixture(t, {
    listTasks: options => {
      seen.push(options);
      return {
        tasks: [
          { id: 'a', title: '喝水', kind: 'reminder', dueAt: '2026-12-08T09:00:00.000Z', status: 'pending' },
          { id: 'b', title: '整理桌面', kind: 'action', dueAt: '2026-12-08T10:00:00.000Z', status: 'done', repeatMinutes: 60 },
        ],
      };
    },
  });

  const result = await post('/api/query', { method: 'list_tasks' });
  assert.equal(result.status, 200);
  assert.equal(result.value.items.length, 2);
  assert.equal(result.value.items[0].title, '喝水');
  assert.equal(result.value.items[1].status, 'done');
  assert.equal(seen[0].limit, 100, 'asks for a full page');
});

test('a bridge without a scheduler refuses instead of pretending', async t => {
  const post = await fixture(t, undefined);
  const result = await post('/api/query', { method: 'list_tasks' });
  assert.equal(result.status, 400);
  assert.equal(result.value.error, 'METHOD_NOT_ALLOWED');
});

test('the memory list is served through the same query route', async t => {
  const post = await fixture(t, { listTasks: () => ({ tasks: [] }) });
  const result = await post('/api/query', { method: 'list_memories' });
  assert.equal(result.status, 200);
  assert.equal(result.value.items.length, 1);
  assert.equal(result.value.items[0].text, '用户喜欢安静');
});
