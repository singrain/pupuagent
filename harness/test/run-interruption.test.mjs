import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interruptionStatus } from '../agent/run-interruption.mjs';

test('host interruption records classify failures without copying private error bodies', () => {
  const secret = 'sk-DO-NOT-PERSIST-this-private-body';
  for (const [message, code] of [['401 Unauthorized', 'AUTH'], ['429 rate limit', 'RATE_LIMIT'],
    ['503 network unavailable', 'CONNECTION'], ['MODEL_RESPONSE_TIMEOUT', 'TIMEOUT'],
    ['EMPTY_RESPONSE', 'EMPTY_RESPONSE'], ['CONTEXT_RECOVERY_FAILED', 'CONTEXT']]) {
    const status = interruptionStatus(Error(`${message}: ${secret}`), { commandCount: 2 });
    assert.equal(status.code, code); assert.equal(status.commandCount, 2);
    assert.ok(!JSON.stringify(status).includes(secret));
    assert.ok(!status.text.includes('全部完成'));
  }
  const stopped = interruptionStatus(Error('503'), { stopped: true, commandCount: 1 });
  assert.equal(stopped.code, 'CANCELLED'); assert.equal(stopped.status, 'cancelled');
  assert.ok(!stopped.text.includes('继续'));
});
