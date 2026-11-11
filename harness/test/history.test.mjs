import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../history.mjs';
import { writeJson } from '../store.mjs';

test('history creates, resumes and switches PI sessions without erasing memories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), [{ text: '测试偏好' }]);
  const history = new SessionHistory(root);
  const one = await history.create();
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '第一段聊天', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'thinking', thinking: '不可显示' }, { type: 'text', text: '**回答**' }], timestamp: Date.now() });
  const two = await history.create();
  assert.notEqual(one.id, two.id);
  const list = await history.list();
  assert.equal(list.items.find(s => s.id === two.id).title, '新对话');
  assert.equal(list.activeId, two.id); assert.equal(list.items.length, 2);
  assert.ok(!JSON.stringify(list).includes('path'));
  const restored = await history.open(one.id, true);
  assert.deepEqual(restored.messages.map(m => m.text), ['第一段聊天', '**回答**']);
  assert.equal((await history.list()).activeId, one.id);
  assert.equal(JSON.parse(await readFile(join(root, 'memory.json'), 'utf8'))[0].text, '测试偏好');
  await assert.rejects(history.open('../../private/file', true), /SESSION_NOT_FOUND/);
  await writeJson(join(root, 'task-session-test.json'), { path: pointer.path });
  assert.equal((await history.open(one.id)).kind, 'task');
  await assert.rejects(history.open(one.id, true), /TASK_SESSION_READ_ONLY/);
  assert.equal((await new SessionHistory(root).list()).items.length, 2);
});


test('a manual session title is stored, wins over derived names, and task rows stay read-only', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-rename-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '这是第一句话，会被当成标题', timestamp: Date.now() });
  const renamed = await history.rename(chat.id, '  广告素材  讨论  ');
  assert.deepEqual(renamed, { id: chat.id, title: '广告素材 讨论' });
  // The override survives a restart and applies to both list and open.
  assert.equal((await new SessionHistory(root).list()).items.find(s => s.id === chat.id).title, '广告素材 讨论');
  const reopened = await history.open(chat.id);
  assert.equal(reopened.title, '广告素材 讨论');
  // A rename never touches the messages themselves.
  assert.deepEqual(reopened.messages.map(m => m.text), ['这是第一句话，会被当成标题']);
  await assert.rejects(history.rename(chat.id, '   '), /SESSION_TITLE_REQUIRED/);
  await assert.rejects(history.rename('../../memory.json', 'x'), /SESSION_NOT_FOUND/);
  // Deleting only hides, so the chosen name comes back with the session.
  const second = await history.create();
  await history.rename(second.id, '第二次对话');
  await history.remove(second.id);
  await history.restore(second.id);
  assert.equal((await history.list()).items.find(s => s.id === second.id).title, '第二次对话');
  // Task rows belong to their task, not to the user.
  await writeJson(join(root, 'task-session-sample.json'), pointer);
  await assert.rejects(history.rename(chat.id, '改名任务'), /SESSION_RENAME_READ_ONLY/);
});

test('session deletion protects the first chat, restores safely and keeps memories and task pointers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-history-delete-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), { sentinel: 'keep' });
  const history = new SessionHistory(root);
  const first = await history.create();
  const second = await history.create();
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const log = await readFile(pointer.path, 'utf8');
  const list = await history.list();
  assert.equal(list.items[0].id, first.id);
  assert.equal(list.items[0].isDefault, true);
  await assert.rejects(history.remove(first.id), /DEFAULT_SESSION_PROTECTED/);
  await assert.rejects(history.remove('../../memory.json'), /SESSION_NOT_FOUND/);
  await history.remove(second.id);
  assert.equal((await history.list()).activeId, first.id);
  // 同一个会话再删一次：它已经隐起来了，结果和第一次一样，不该报错。
  // 忙碌时点一下、忙完再点一下就会走到这里。
  await history.remove(second.id);
  assert.equal((await new SessionHistory(root).list()).items.length, 1);
  await assert.rejects(history.open(second.id, true), /SESSION_NOT_FOUND/);
  assert.equal(await readFile(pointer.path, 'utf8'), log);
  assert.equal(JSON.parse(await readFile(join(root, 'memory.json'), 'utf8')).sentinel, 'keep');
  await history.restore(second.id);
  assert.equal((await history.list()).items.length, 2);
  await writeJson(join(root, 'task-session-sample.json'), pointer);
  await history.remove(second.id);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'task-session-sample.json'), 'utf8')), pointer);
  assert.equal((await history.list()).defaultId, first.id);
});
