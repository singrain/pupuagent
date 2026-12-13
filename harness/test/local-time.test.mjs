import assert from 'node:assert/strict';
import test from 'node:test';
import { clockLine } from '../agent/pi-engine.mjs';

// 这一行就是模型看到的“现在几点”。只给 UTC 加个时区名的话，每个看时间的人
// 都得自己算一遍；漏算了人不会发现自己在说错话，只会自信地说“你该睡了”，
// 而屏幕上写着上午十点。
const utcMorning = new Date('2026-12-13T02:53:49.048Z');

test('时间行里带的是用户时区的本地时间，不是让模型自己换算的 UTC', () => {
  const line = clockLine('Asia/Shanghai', utcMorning);
  // UTC 02:53 在上海是上午 10:53
  assert.match(line, /本地 2026-12-13 10:53:49/);
});

test('UTC 也保留，定时任务要的是可换算的绝对时间', () => {
  const line = clockLine('Asia/Shanghai', utcMorning);
  assert.match(line, /2026-12-13T02:53:49\.048Z/);
});

test('换一个时区，本地时间跟着变', () => {
  const line = clockLine('America/New_York', utcMorning);
  // UTC 02:53 在纽约是前一天晚上 21:53
  assert.match(line, /本地 2026-12-12 21:53:49/);
});

test('早晚、作息这类判断，明确以本地时间为准', () => {
  assert.match(clockLine('Asia/Shanghai', utcMorning), /以本地为准/);
});
