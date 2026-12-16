import assert from 'node:assert/strict';
import { test } from 'node:test';
import { link, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileAccess } from '../store/files.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { friendlyError } from '../agent/companion.mjs';

async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-guards-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'app'), files = join(root, 'files');
  await mkdir(app); await mkdir(files);
  const access = new FileAccess(app); await access.setRoots([files]);
  return { app, files, access, tools: Object.fromEntries(access.tools().map(tool => [tool.name, tool])) };
}

test('a file with several hard links cannot be written through the file tools', async t => {
  const { files, tools } = await area(t);
  await writeFile(join(files, 'original.txt'), 'original');
  // A second name for the same inode: editing through it would sidestep the
  // authorization boundary the path check is meant to enforce.
  await link(join(files, 'original.txt'), join(files, 'alias.txt'));
  await assert.rejects(tools.file_write.execute('t', { path: join(files, 'original.txt'), content: 'changed' }), /硬链接/);
  await assert.rejects(tools.file_edit.execute('t', { path: join(files, 'alias.txt'), edits: [{ oldText: 'original', newText: 'changed' }] }), /硬链接/);
  assert.equal(await readFile(join(files, 'original.txt'), 'utf8'), 'original');
  // A single-link file is still writable.
  await writeFile(join(files, 'plain.txt'), 'plain');
  await tools.file_write.execute('t', { path: join(files, 'plain.txt'), content: 'rewritten' });
  assert.equal(await readFile(join(files, 'plain.txt'), 'utf8'), 'rewritten');
});

test('file_move refuses to overwrite an existing target', async t => {
  const { files, tools } = await area(t);
  await writeFile(join(files, 'a.txt'), 'first');
  await writeFile(join(files, 'b.txt'), 'second');
  await assert.rejects(tools.file_move.execute('t', { from: join(files, 'a.txt'), to: join(files, 'b.txt') }), /不能覆盖/);
  assert.equal(await readFile(join(files, 'b.txt'), 'utf8'), 'second');
  assert.equal(await readFile(join(files, 'a.txt'), 'utf8'), 'first', 'a refused move must leave the source alone');
  await tools.file_move.execute('t', { from: join(files, 'a.txt'), to: join(files, 'c.txt') });
  assert.equal(await readFile(join(files, 'c.txt'), 'utf8'), 'first');
});

test('connection failures are translated into messages a user can act on', () => {
  assert.match(friendlyError(new Error('MODEL_RESPONSE_TIMEOUT')), /模型响应超时/);
  assert.doesNotMatch(friendlyError(new Error('MODEL_RESPONSE_TIMEOUT')), /可能是网络/);
  assert.match(friendlyError(new Error('REQUEST_ABORTED')), /请求已停止/);
  // Two different failures, two messages:
  // truncated output isn't new chat, huge context isn't retry.
  assert.match(friendlyError(new Error('RESPONSE_TRUNCATED')), /被截断/);
  assert.doesNotMatch(friendlyError(new Error('RESPONSE_TRUNCATED')), /请重试；也可以新建对话/);
  assert.match(friendlyError(new Error('CONTEXT_RECOVERY_FAILED')), /装不下/);
  assert.doesNotMatch(friendlyError(new Error('CONTEXT_RECOVERY_FAILED')), /被截断/);
  assert.match(friendlyError(new Error('EMPTY_RESPONSE')), /没有返回有效内容/);
  assert.match(friendlyError(new Error('401 unauthorized')), /密钥没有通过验证/);
  assert.match(friendlyError(new Error('MODEL_NOT_FOUND')), /没有找到这个模型/);
  assert.match(friendlyError(new Error('429 rate limit exceeded')), /限流或额度不足/);
  // DeepSeek answers an empty prepaid balance with 402, not 429. It used to fall through to the
  // generic "couldn't connect" line, which sends the user looking for a network problem.
  assert.match(friendlyError(new Error('402 Insufficient Balance')), /余额不够/);
  // The SDK keeps the HTTP status on the error object; a wrapped message may lose the digits.
  const bare402 = Object.assign(new Error('Payment Required'), { status: 402 });
  assert.match(friendlyError(bare402), /余额不够/);
  const bare429 = Object.assign(new Error('Too Many Requests'), { status: 429 });
  assert.match(friendlyError(bare429), /限流或额度不足/);
  assert.doesNotMatch(friendlyError(new Error('402 Insufficient Balance')), /网络或服务暂时不可用/);
  // 402 must win over the auth branch: both mention the account, only one is fixed by topping up.
  assert.doesNotMatch(friendlyError(new Error('402 Insufficient Balance')), /密钥没有通过验证/);
  assert.match(friendlyError(new Error('socket hang up')), /网络或服务暂时不可用/);
  // A missing error object must still produce a usable sentence, never "undefined".
  const fallback = friendlyError(undefined);
  assert.ok(fallback.length > 0);
  assert.ok(!fallback.includes('undefined'));
});

test('the task tools list tasks and refuse to cancel one that already finished', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-tasktools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const now = Date.parse('2026-10-15T04:00:00Z');
  const scheduler = new Scheduler(root, { now: () => now }); await scheduler.init();
  const tools = Object.fromEntries(scheduler.tools().map(tool => [tool.name, tool]));
  const created = await scheduler.create({ kind: 'reminder', title: '喝水', text: '喝水', dueAt: new Date(now + 60000).toISOString() });
  const listed = JSON.parse((await tools.list_tasks.execute()).content[0].text);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].title, '喝水');
  assert.equal(listed[0].status, 'pending');
  assert.equal(JSON.parse((await tools.cancel_task.execute('t', { id: created.id })).content[0].text).status, 'cancelled');
  assert.equal(JSON.parse((await tools.list_tasks.execute()).content[0].text)[0].status, 'cancelled');
  await assert.rejects(tools.cancel_task.execute('t', { id: created.id }), /没有找到待执行任务/);
  await assert.rejects(tools.cancel_task.execute('t', { id: 'no-such-task' }), /没有找到待执行任务/);
});
