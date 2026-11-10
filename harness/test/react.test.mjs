import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../history.mjs';
import { writeJson } from '../store.mjs';

// A reaction is not a message. It rides on the user message it followed, so reopening a
// session must show the same number of lines the person saw, with a face under one of them.
test('a reaction attaches to the last user message instead of becoming its own line', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-react-list-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), []);
  const history = new SessionHistory(root);
  const { id } = await history.create();
  const { items } = await history.inventory();
  const manager = SessionManager.open(items.find(s => s.id === id).path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '在吗', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: '在。', timestamp: Date.now() });
  manager.appendCustomEntry('pupu-react', { emoji: '👌' });
  manager.appendMessage({ role: 'user', content: '那我先睡了', timestamp: Date.now() });
  manager.appendCustomEntry('pupu-react', { emoji: '🌙' });

  const opened = await history.open(id, true);
  assert.deepEqual(opened.messages.map(m => m.text), ['在吗', '在。', '那我先睡了']);
  assert.deepEqual(opened.messages.map(m => m.react?.emoji ?? null), ['👌', null, '🌙']);
  assert.equal(opened.messages[1].role, 'assistant');
  // 图与表情互不替代：表情不能把上一条用户消息的图顶掉。
  assert.deepEqual(opened.messages.map(m => m.images.length), [0, 0, 0]);
  manager.appendCustomEntry('pupu-react', { emoji: '' });
  const again = await history.open(id, true);
  assert.deepEqual(again.messages.map(m => m.text), ['在吗', '在。', '那我先睡了']);
});
