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

test('a long table with a shared prompt prefix is not mistaken for a repetition loop', () => {
  // Reproduces the 14-image prompt table: every row starts with the same
  // 24+ char "Photorealistic 1:1 lifestyle photo..." cell, but each row is a
  // different product/size. The old any-substring-in-3000 guard aborted around
  // row 10 while streaming that shared prefix.
  const guard = createRepetitionGuard();
  const header = '| # / 建议文件名 | 用在哪 | 尺寸 | 生图提示词 (English) |\n|---|---|---|---|\n';
  const rows = Array.from({ length: 14 }, (_, index) =>
    `| ${index + 1} row_${index} | US AC1.0 [Vendor${index % 3}] | 1:1 1200x1200; 旧图 ${324523578467 + index} | ` +
    `Photorealistic 1:1 lifestyle photo: a hand holding a TV remote in a bright living room, variant ${index} |\n`
  ).join('');
  assert.equal(feed(guard, header + rows, 7), false);
});

test('a wide Markdown table delimiter row is structure, not a repetition loop', () => {
  const header = '12-25 至 12-27 数据\n\n| 包 | 日期 | 活跃用户 | 新增用户 | 新增订阅 | 订阅收入 | 广告收入 | 人均广告收入 | 日消耗 | CPI | 近30天消耗 | 次日留存 |\n';
  for (const cell of ['----', '---', ':---:', ' --- ']) {
    const separator = `|${Array(12).fill(cell).join('|')}|\n`;
    const rows = Array.from({ length: 4 }, (_, index) => `| pkg | 12-${25 + index} | 100 | 5 | 1 | 20 | 30 | 4 | 50 | 8 | 900 | 31% |\n`).join('');
    for (const size of [1, 7, 23]) {
      const guard = createRepetitionGuard();
      assert.equal(feed(guard, header + separator + rows, size), false, `cell=${JSON.stringify(cell)} chunk=${size}`);
    }
  }
});

test('repeating whole separator lines is still caught as a loop', () => {
  const guard = createRepetitionGuard();
  assert.equal(feed(guard, '|---|---|---|---|---|\n'.repeat(10), 7), true);
});

test('the window only keeps the tail, so a long healthy answer stays cheap', () => {
  const guard = createRepetitionGuard({ window: 400 });
  const long = '这是一段正常的长回答，内容在推进，没有原地打转。'.repeat(20);
  feed(guard, long);
  assert.ok(guard.length <= 400);
});
