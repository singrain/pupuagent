import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';
import { writeJson } from '../store.mjs';

const message = (role, text) => `${JSON.stringify({
  type: 'message',
  message: { role, content: [{ type: 'text', text }], timestamp: Date.now() },
})}\n`;

test('shared-space board worker sessions never become visible user chats', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-board-session-hidden-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // Earlier than the real conversation, so an unfiltered default selection would pick it.
  const board = SessionManager.create(root, join(root, 'sessions'));
  board.appendMessage({
    role: 'user',
    content: [{ type: 'text', text: '[共享空间 @ 提醒 | 看板：AI]\n内部提醒正文' }],
    timestamp: Date.now() - 1000,
  });
  board.appendMessage({
    role: 'assistant',
    content: [{ type: 'text', text: '已在卡片下回复。' }],
    timestamp: Date.now(),
  });
  const boardPath = board.getSessionFile();
  const boardId = board.getSessionId();
  await writeJson(join(root, 'board-session-board-test-root-test.json'), { path: boardPath });

  const history = new SessionHistory(root);
  const chat = await history.createDetached({ title: '正常对话' });
  await appendFile(chat.path, message('user', '你好'));
  await appendFile(chat.path, message('assistant', '你好，我在。'));

  const inventory = await history.inventory();
  assert.deepEqual(inventory.items.map(item => item.id), [chat.id]);
  assert.equal(inventory.defaultId, chat.id);
  assert.equal(inventory.activeId, null);
  assert.equal(await history.unreadTotal(), 1, '内部子会话不能贡献未读角标');

  const list = await history.list();
  assert.equal(list.items.length, 1);
  assert.equal(JSON.stringify(list).includes('共享空间'), false);
  assert.equal((await history.search('内部提醒正文')).hits.length, 0);
  await assert.rejects(history.target(boardId), /SESSION_NOT_FOUND/);
  await assert.rejects(history.open(boardId), /SESSION_NOT_FOUND/);
});
