import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../history.mjs';

// 一窗历史：长会话整份投影能到 78MB，跨进程搬一次要在 UI 线程反序列化。
// 这些测试盯住切片的方向和边界——错一个方向，「更早」就变成「更近」。
async function session(t, count) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-window-'));
  const manager = SessionManager.create(root, join(root, 'sessions'));
  for (let i = 0; i < count; i += 1) {
    manager.appendMessage({ role: i % 2 ? 'assistant' : 'user', content: `第${i}条`, timestamp: Date.now() });
  }
  const history = new SessionHistory(root);
  const { items } = await history.inventory();
  return { history, id: items[0].id };
}

test('没有窗口参数时照旧返回全部', async t => {
  const { history, id } = await session(t, 12);
  const opened = await history.open(id);
  assert.equal(opened.messages.length, 12);
  assert.equal(opened.total, 12);
});

test('窗口从最新一端算起，最早的那些留给下一次', async t => {
  const { history, id } = await session(t, 12);
  const page = await history.open(id, false, { limit: 5, offset: 0 });
  assert.deepEqual(page.messages.map(m => m.text), ['第7条', '第8条', '第9条', '第10条', '第11条']);
  assert.equal(page.total, 12, '总数是整段的，不是这一窗的');
});

test('第二窗接着往更早走', async t => {
  const { history, id } = await session(t, 12);
  const page = await history.open(id, false, { limit: 5, offset: 5 });
  assert.deepEqual(page.messages.map(m => m.text), ['第2条', '第3条', '第4条', '第5条', '第6条']);
});

test('剩下不够一窗时给剩下的那些，不会重复上一窗', async t => {
  const { history, id } = await session(t, 12);
  const page = await history.open(id, false, { limit: 5, offset: 10 });
  assert.deepEqual(page.messages.map(m => m.text), ['第0条', '第1条']);
});

test('翻过头就是空的，不越界也不回绕', async t => {
  const { history, id } = await session(t, 12);
  const page = await history.open(id, false, { limit: 5, offset: 99 });
  assert.deepEqual(page.messages, []);
  assert.equal(page.total, 12);
});

test('一窗比会话还长时就是全部', async t => {
  const { history, id } = await session(t, 3);
  const page = await history.open(id, false, { limit: 300, offset: 0 });
  assert.equal(page.messages.length, 3);
});
