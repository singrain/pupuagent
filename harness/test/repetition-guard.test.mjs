import assert from 'node:assert/strict';
import test from 'node:test';
import { createRepetitionGuard } from '../agent/repetition-guard.mjs';

const feed = (guard, text, size = 7) => {
  for (let index = 0; index < text.length; index += size) {
    if (guard.push(text.slice(index, index + size))) return true;
  }
  return false;
};

test('ordinary prose never trips the guard', () => {
  const guard = createRepetitionGuard();
  const prose = '用户问的是清单要不要可见，我说应该可见但不要放进消息流。'
    + '顶部那条空白带本来就是空的，放一行摘要正好，不占对话高度。'
    + '点开能看到全部条目，blocked 标红，没有清单就不画。';
  assert.equal(feed(guard, prose.repeat(3)), false);
});

test('a degenerating stream of the same sentence is caught', () => {
  const guard = createRepetitionGuard();
  assert.equal(feed(guard, '执行。'.repeat(80)), true);
});

test('a repeated paragraph is caught too, not just short fragments', () => {
  const guard = createRepetitionGuard();
  const line = '我先看一下这个文件的完整内容，再决定改哪一处，别凭行号猜。';
  assert.equal(feed(guard, line.repeat(8)), true);
});

test('a short burst below the threshold is not mistaken for a loop', () => {
  const guard = createRepetitionGuard();
  assert.equal(feed(guard, '好。'.repeat(4)), false);
});

test('the window only keeps the tail, so a long healthy answer stays cheap', () => {
  const guard = createRepetitionGuard({ window: 400 });
  const long = '这是一段正常的长回答，内容在推进，没有原地打转。'.repeat(20);
  feed(guard, long);
  assert.ok(guard.length <= 400);
});
