import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPausableDeadline } from '../pausable-deadline.mjs';

// Everything is driven by hand: a fake clock plus a fake timer registry that also keeps
// cleared callbacks, so "a callback already entered the queue" can be simulated directly
// instead of trusting that clearTimeout succeeded.

function harness() {
  let now = 0, seq = 0;
  const pending = new Map();     // id -> fire time
  const callbacks = new Map();   // id -> callback, kept even after clearing
  const fired = [];
  return {
    deadline: null,
    now: () => now,
    setTimer: (cb, ms) => { const id = ++seq; callbacks.set(id, cb); pending.set(id, now + ms); return id; },
    clearTimer: id => pending.delete(id),
    advance: ms => { now += ms; },
    /// Fire every timer whose deadline has passed.
    tick: () => { for (const [id, at] of [...pending]) if (at <= now) { pending.delete(id); callbacks.get(id)(); } },
    /// Fire a callback that was already cleared: the queued-but-stale case.
    invokeStale: id => callbacks.get(id)(),
    pendingCount: () => pending.size,
    lastId: () => seq,
    onFire: () => fired.push(now),
    fired: () => fired,
  };
}

function build() {
  const h = harness();
  h.deadline = createPausableDeadline({ onFire: h.onFire, now: h.now, setTimer: h.setTimer, clearTimer: h.clearTimer });
  return h;
}

test('a partial budget before sleep resumes with only the remainder', () => {
  const h = build();
  h.deadline.arm(1000);
  h.advance(300);                       // 300 of 1000 spent
  h.deadline.pause();
  h.advance(10 * 60 * 1000);            // a long sleep must not count
  h.deadline.resume();
  assert.equal(h.deadline.state().budget, 700, 'resume keeps the remainder, not a fresh 1000');

  h.advance(699); h.tick();
  assert.deepEqual(h.fired(), [], 'not yet');
  h.advance(1); h.tick();
  assert.deepEqual(h.fired(), [700 + 300 + 10 * 60 * 1000], 'fires exactly at the remainder');
});

test('a budget exhausted before sleep terminates once, never revives, never waits', () => {
  const h = build();
  h.deadline.arm(500);
  h.advance(500);
  h.deadline.pause();                   // paused right as it was due
  h.deadline.resume();
  assert.equal(h.fired().length, 1, 'an exhausted budget must fire once');
  assert.equal(h.deadline.state().armed, false, 'and must not leave an unsupervised timer');

  h.deadline.resume();                  // a second resume adds nothing
  assert.equal(h.fired().length, 1, 'no second fire');
});

test('repeated sleep/wake cycles never hand out extra budget', () => {
  const h = build();
  h.deadline.arm(1000);
  for (let i = 0; i < 5; i++) {
    h.advance(100);
    h.deadline.pause();
    h.advance(60_000);                  // sleep each round
    h.deadline.resume();
  }
  assert.equal(h.deadline.state().budget, 500, 'spent time adds up; sleep adds nothing');
  h.deadline.pause(); h.deadline.resume();   // idempotent-ish extra cycles
  assert.equal(h.deadline.state().budget, 500);
});

test('cancel is terminal: a later wake cannot re-arm', () => {
  const h = build();
  h.deadline.arm(1000);
  h.advance(100);
  h.deadline.cancel();
  h.deadline.resume();                  // wake after cancel
  h.deadline.arm(1000);                 // any later arm attempt too
  assert.equal(h.deadline.state().armed, false, 'nothing may be armed after cancel');
  h.advance(10_000); h.tick();
  assert.deepEqual(h.fired(), [], 'and nothing fires');
});

test('an already-queued callback is stale after pause, re-arm and cancel', () => {
  const h = build();
  h.deadline.arm(1000);
  const first = h.lastId();
  h.deadline.pause();                   // clears it, but the callback may already be queued
  h.deadline.resume();
  h.invokeStale(first);                 // simulate the queued callback arriving late
  assert.deepEqual(h.fired(), [], 'a stale callback must not fire');

  const second = h.lastId();
  h.deadline.cancel();
  h.invokeStale(second);
  assert.deepEqual(h.fired(), [], 'and neither may one queued before a cancel');
});

test('a backwards clock jump cannot hand out free budget', () => {
  const h = build();
  h.deadline.arm(1000);
  h.advance(400);                       // 400 of 1000 spent
  h.deadline.pause();
  h.advance(-1000);                     // time synchronisation moves the clock backwards
  h.deadline.resume();
  assert.equal(h.deadline.state().budget, 600,
    'a rolled-back clock may not inflate the remaining budget');
});

test('without any sleep event a real timeout still fires', () => {
  const h = build();
  h.deadline.arm(800);
  h.advance(799); h.tick();
  assert.deepEqual(h.fired(), [], 'still waiting');
  h.advance(1); h.tick();
  assert.deepEqual(h.fired(), [800], 'the original protection stays intact');
  assert.equal(h.deadline.state().fired, true);
});
