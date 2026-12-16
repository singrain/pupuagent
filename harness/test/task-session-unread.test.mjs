import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionHistory } from '../store/history.mjs';

/// Task sessions are read-only logs not shown in the sidebar. Counting them unread
/// means a badge and notification leading to an empty page.

const reply = () => `${JSON.stringify({ type: 'message',
  message: { role: 'assistant', content: 'done', timestamp: Date.now() - 1000 } })}\n`;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pupu-task-unread-'));
  const history = new SessionHistory(root);
  return { root, history };
}

test('任务会话永远不算未读', async () => {
  const { root, history } = await fixture();

  // One ordinary session and one task session, each with one unread reply.
  const chat = await history.createDetached({ title: 'ordinary' });
  await appendFile(chat.path, reply());
  const task = await history.createDetached({ title: 'job' });
  await appendFile(task.path, reply());
  // The task session's identity is declared by this pointer file; inventory reads kind === 'task'.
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
