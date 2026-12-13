import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionHistory } from '../store/history.mjs';

/// 任务会话是只读的执行记录，侧栏本来就不展示它。它算未读的后果很具体：
/// 角标亮着、系统通知弹出来，点进去却是一个「请从左侧选择对话」的空页。
/// 用户根本看不到它，也就不该被通知带去那里。

const reply = () => `${JSON.stringify({ type: 'message',
  message: { role: 'assistant', content: 'done', timestamp: Date.now() - 1000 } })}\n`;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pupu-task-unread-'));
  const history = new SessionHistory(root);
  return { root, history };
}

test('任务会话永远不算未读', async () => {
  const { root, history } = await fixture();

  // 一条普通会话和一条任务会话，都有一条没被读过的回复。
  const chat = await history.createDetached({ title: 'ordinary' });
  await appendFile(chat.path, reply());
  const task = await history.createDetached({ title: 'job' });
  await appendFile(task.path, reply());
  // 任务会话的身份由这个指针文件声明，inventory 靠它认出 kind === 'task'。
  await writeFile(join(root, `task-session-${task.id}.json`), JSON.stringify({ path: task.path }));

  const { items } = await history.inventory();
  const chatItem = items.find(item => item.id === chat.id);
  const taskItem = items.find(item => item.id === task.id);

  assert.ok(chatItem, '普通会话应该在');
  assert.equal(chatItem.unread, 1, '普通会话该算未读');
  assert.ok(taskItem, '任务会话仍在清单里——任务页要用它');
  assert.equal(taskItem.kind, 'task');
  assert.equal(taskItem.unread, 0, '任务会话不该算未读');
  assert.equal(await history.unreadTotal(), 1, '角标只算普通会话');
});
