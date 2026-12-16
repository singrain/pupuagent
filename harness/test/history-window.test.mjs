import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';

// One window of history: whole long sessions reach 78MB. These tests watch slice
// direction and bounds — wrong direction turns earlier into nearer.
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

// The phone path uses absolute positions (before), a different algorithm from offset-from-end; both must land on the same range.
test('before 指的是「这一页截止在哪」，从那儿往前取', async t => {
  const { history, id } = await session(t, 12);
  const newest = await history.open(id, false, { limit: 4, before: 12 });
  assert.deepEqual(newest.messages.map(m => m.text), ['第8条', '第9条', '第10条', '第11条']);
  const earlier = await history.open(id, false, { limit: 4, before: 8 });
  assert.deepEqual(earlier.messages.map(m => m.text), ['第4条', '第5条', '第6条', '第7条']);
});

test('before 越过末尾就取末尾那一段，不会空', async t => {
  const { history, id } = await session(t, 12);
  const page = await history.open(id, false, { limit: 3, before: 99 });
  assert.deepEqual(page.messages.map(m => m.text), ['第9条', '第10条', '第11条']);
});

test('before 到 0 就是到头了', async t => {
  const { history, id } = await session(t, 12);
  const page = await history.open(id, false, { limit: 4, before: 0 });
  assert.deepEqual(page.messages, []);
  assert.equal(page.total, 12);
});

test('offset 和 before 两种说法取到同一段', async t => {
  const { history, id } = await session(t, 20);
  const byOffset = await history.open(id, false, { limit: 5, offset: 4 });
  const byBefore = await history.open(id, false, { limit: 5, before: 16 });
  assert.deepEqual(byOffset.messages.map(m => m.text), byBefore.messages.map(m => m.text));
});

test('搜索预览定位到旧消息，向前翻页不重叠，也不标已读', async t => {
  const { history, id } = await session(t, 100);
  const { hits } = await history.search('第32条', { includeTitles: false });
  const page = await history.open(id, false, { limit: 10, anchor: hits[0].messageId });
  assert.equal(page.messages[5].text, '第32条');
  assert.equal(page.windowEnd, 37);
  const older = await history.open(id, false, { limit: 10, before: page.windowEnd - page.messages.length });
  assert.equal(older.messages.at(-1).text, '第26条');
  assert.equal((await history.list()).items[0].unread, 1);
});
