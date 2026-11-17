import assert from 'node:assert/strict';
import test from 'node:test';
import { retryPolicy } from '../pi-engine.mjs';

// SDK 的 provider 层默认 maxRetries 是 0：一个 429 会直接把整轮作废。
// 真限流多半是“等一下就好了”，所以这里要留一次短退避重试。
test('a rate-limited request is retried once before the turn is declared dead', () => {
  const normal = retryPolicy(false);
  assert.equal(normal.enabled, true);
  assert.equal(normal.provider.maxRetries, 1);
  // 重试间隔要短：用户能接受等一下，不能接受卡半分钟。
  assert.ok(normal.baseDelayMs <= 2000);
});

test('probing a model never retries: the settings page must not hang', () => {
  const probe = retryPolicy(true);
  assert.equal(probe.enabled, false);
});
