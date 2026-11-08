import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../history.mjs';

const settle = () => new Promise(resolve => setTimeout(resolve, 5));

/// 写一条消息进当前激活的会话文件。timestamp 用真实的 Date，不用放大数：已读时间是墙钟。
async function say(root, role, text) {
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role, content: text, timestamp: Date.now() });
}

test('unread counts what arrived after the last time the user looked', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-unread-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();

  // 全新会话一条回复都没有，不该凭空有个红点。
  assert.equal(await history.unreadTotal(), 0);
  assert.equal((await history.list()).items.find(s => s.id === chat.id).unread, 0);

  // 用户发一句 + 回复一句：用户自己说的话不算未读，所以只有 1 条。
  await say(root, 'user', '你好');
  await say(root, 'assistant', '在的');
  assert.equal(await history.unreadTotal(), 1);

  // 再回两条：数字必须是 3，而不是固定 1，也不是按会话数算。
  await say(root, 'assistant', '第二句');
  await say(root, 'assistant', '第三句');
  assert.equal(await history.unreadTotal(), 3);

  // 打开会话 = 看见，归零。这是真的归零，不是把红点藏起来。
  await history.open(chat.id, true);
  assert.equal(await history.unreadTotal(), 0);

  // 之后只追加用户自己的话，不该重新点亮。
  await say(root, 'user', '嗯');
  assert.equal(await history.unreadTotal(), 0);

  // 回复才重新计数。
  await settle();
  await say(root, 'assistant', '新回复');
  assert.equal(await history.unreadTotal(), 1);
});

test('unread spans sessions and survives a restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-unread-multi-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const first = await history.create();
  await say(root, 'assistant', 'a1');
  await say(root, 'assistant', 'a2');
  const second = await history.create();
  await say(root, 'assistant', 'b1');
  await history.open(second.id, true);

  // 第二个会话已读，第一个还有两条：总数必须跨会话累加。
  assert.equal(await history.unreadTotal(), 2);

  // 换一个实例读同一个目录：已读位置是落盘的，不是内存里的。
  assert.equal(await new SessionHistory(root).unreadTotal(), 2);
  assert.equal((await history.list()).items.find(s => s.id === first.id).unread, 2);
});

test('reading without activating does not mark anything read', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-unread-preview-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  await say(root, 'assistant', '等着你看');
  assert.equal(await history.unreadTotal(), 1);
  // 侧栏预览、后台清理都走这条，不能顺手把未读抹掉。
  await history.open(chat.id, false);
  assert.equal(await history.unreadTotal(), 1);
});
