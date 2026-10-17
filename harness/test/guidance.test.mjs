import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PiEngine } from '../pi-engine.mjs';

// Steering must refuse explicitly instead of ever degrading into a normal send, and it
// must accept literal text only: no slash-command path may be reachable through it.
// The session is stubbed, so this needs no model, no network and no product changes.

function engineWithStub() {
  const engine = new PiEngine({ root: '/nonexistent-for-steering-test' });
  const steered = [];
  engine.session = { agent: { steer: message => steered.push(message), hasQueuedMessages: () => steered.length > 0 } };
  return { engine, steered };
}

test('steering refuses with an explicit reason when nothing is running', () => {
  const engine = new PiEngine({ root: '/nonexistent-for-steering-test' });
  engine.session = null;
  assert.deepEqual(engine.steer('你好'), { accepted: false, reason: 'NOT_ACTIVE' });
  assert.equal(engine.hasQueuedGuidance(), false);
});

test('steering refuses empty, oversized and command-shaped text', () => {
  const { engine, steered } = engineWithStub();
  assert.deepEqual(engine.steer('   '), { accepted: false, reason: 'EMPTY' });
  assert.deepEqual(engine.steer(''), { accepted: false, reason: 'EMPTY' });
  assert.deepEqual(engine.steer('x'.repeat(4097)), { accepted: false, reason: 'TOO_LARGE' });
  assert.deepEqual(engine.steer('/help'), { accepted: false, reason: 'NOT_PLAIN_TEXT' });
  assert.deepEqual(engine.steer(' /模型 换成别的'), { accepted: false, reason: 'NOT_PLAIN_TEXT' });
  assert.deepEqual(steered, [], 'nothing may reach the agent queue on refusal');
});

test('accepted guidance is queued as a literal user message and trimmed', () => {
  const { engine, steered } = engineWithStub();
  assert.deepEqual(engine.steer('  第三条改成 A  '), { accepted: true });
  assert.equal(steered.length, 1);
  assert.equal(steered[0].role, 'user');
  assert.equal(steered[0].content, '第三条改成 A');
  assert.equal(typeof steered[0].timestamp, 'number');
  assert.equal(engine.hasQueuedGuidance(), true);
});

test('exactly 4096 bytes are allowed and one more is not', () => {
  const { engine } = engineWithStub();
  assert.deepEqual(engine.steer('a'.repeat(4096)), { accepted: true });
  assert.deepEqual(engine.steer('b'.repeat(4097)), { accepted: false, reason: 'TOO_LARGE' });
});
