import assert from 'node:assert/strict';
import test from 'node:test';
import { retryPolicy } from '../agent/pi-engine.mjs';

// The SDK's provider layer defaults maxRetries to 0: one 429 kills the turn.
// Real rate limits mostly just need a moment, so two short retries.
test('a rate-limited request is retried a couple of times before the turn is declared dead', () => {
  const normal = retryPolicy(false);
  assert.equal(normal.enabled, true);
  assert.equal(normal.provider.maxRetries, 2);
  assert.ok(normal.maxRetries >= 4, 'agent 层要给网络抖动留余地');
  // Retry delay must be short: waiting is fine, half a minute is not.
  assert.ok(normal.baseDelayMs <= 2000);
});

test('probing a model never retries: the settings page must not hang', () => {
  const probe = retryPolicy(true);
  assert.equal(probe.enabled, false);
});
