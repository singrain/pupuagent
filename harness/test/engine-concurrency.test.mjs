import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PiEngine } from '../agent/pi-engine.mjs';

// Only borrows the prototype scheduling logic: tests who may enter, not model calls.
const bare = () => Object.create(PiEngine.prototype);

test('a second turn waits for the running one instead of replacing it', async () => {
  const engine = bare();
  await engine._acquireTurn(1000);
  assert.equal(engine._activeTurn, true);

  let released = false;
  const waiting = engine._acquireTurn(2000).then(() => { released = true; });
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(released, false, 'the second turn must not enter while the first is running');

  engine._activeTurn = false; // first turn ended
  await waiting;
  assert.equal(released, true);
  assert.equal(engine._activeTurn, true);
});

test('a turn that waits too long says it is busy instead of corrupting the running one', async () => {
  const engine = bare();
  await engine._acquireTurn(1000);
  const started = Date.now();
  await assert.rejects(engine._acquireTurn(300), error => error.code === 'ENGINE_BUSY');
  assert.ok(Date.now() - started >= 250, 'it should wait before giving up');
});

test('the slot is released even when the turn throws', async () => {
  const engine = bare();
  engine._run = async () => { throw new Error('boom'); };
  await assert.rejects(engine.run({}, 'k', 'hi'), /boom/);
  assert.equal(engine._activeTurn, false);
  // After release the next turn enters immediately, no retry.
  engine._run = async () => 'ok';
  assert.equal(await engine.run({}, 'k', 'again'), 'ok');
});
