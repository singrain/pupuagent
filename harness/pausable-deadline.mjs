// A deadline whose remaining budget survives a machine sleep.
//
// Lifecycle events (native willSleep/didWake) drive pause/resume; the clock is injectable
// so the compromises below are testable without a real sleep. Semantics, all deliberate:
// - pause freezes the remaining budget and drops the timer; resume re-arms exactly the
//   remainder. A wake never hands out a fresh budget and never revives an exhausted one.
// - repeated pause/resume is idempotent, and a resume without a pause does nothing.
// - `version` invalidates callbacks that are already queued: clearTimeout cannot recall
//   them, so every arm/pause/resume/cancel bumps it and a stale callback simply returns.
// - `cancel()` is terminal: no wake may re-arm afterwards.
// - an exhausted budget (<= 0 at resume) fires exactly once instead of leaving an
//   unsupervised deadline behind.
export function createPausableDeadline({
  onFire,
  // Monotonic by default: Date.now jumps on time synchronisation or a manual change, and
  // a backwards jump would hand out free budget to a paused-then-resumed deadline.
  // Callers may still inject a clock; the target runtime's behaviour is the thing that
  // must be measured, not assumed.
  now = () => Number(process.hrtime.bigint() / 1000000n),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let budget = null;      // remaining budget while paused, or the armed duration
  let armedAt = null;     // monotonic reading when armed
  let paused = false;
  let fired = false;
  let cancelled = false;
  let version = 0;
  let timer = null;

  const drop = () => { if (timer !== null) { clearTimer(timer); timer = null; } armedAt = null; };

  const fire = expected => {
    if (fired || cancelled || expected !== version) return;
    fired = true;
    drop();
    onFire?.();
  };

  /// (Re)arms with a full budget. A cancelled deadline refuses; a paused one remembers
  /// the budget for resume instead of arming now.
  const arm = ms => {
    drop();
    if (cancelled) { version += 1; return; }
    budget = ms;
    version += 1;
    if (paused) return;
    armedAt = now();
    const expected = version;
    timer = setTimer(() => fire(expected), ms);
  };

  /// Freezes the remaining budget. Idempotent; does nothing after cancel.
  const pause = () => {
    if (cancelled || paused) return;
    paused = true;
    version += 1;                       // any queued callback is stale from here on
    if (timer !== null && armedAt !== null) {
      // Defensive as well as monotonic by default: a non-monotonic or rolled-back clock
      // must never turn spent time into extra budget.
      const spent = Math.max(0, now() - armedAt);
      budget = Math.max(0, budget - spent);
    }
    drop();
  };

  /// Resumes with exactly the remainder. An exhausted budget terminates once.
  const resume = () => {
    if (cancelled || !paused) return;
    paused = false;
    if (budget === null) return;
    if (budget <= 0) { version += 1; fire(version); return; }
    version += 1;
    armedAt = now();
    const expected = version;
    timer = setTimer(() => fire(expected), budget);
  };

  /// Terminal: nothing may re-arm afterwards, and a queued callback goes stale.
  const cancel = () => {
    cancelled = true;
    paused = false;
    version += 1;
    drop();
  };

  const state = () => ({ budget, paused, fired, cancelled, version, armed: timer !== null });

  return { arm, pause, resume, cancel, state };
}
