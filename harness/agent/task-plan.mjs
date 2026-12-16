// The plan for multi-step tasks.
//
// Judging "done" used to be a guess by another model call: it saw only the last dozen
// messages, not what remained of a long spec, and said completed. The plan turns it
// into arithmetic: open steps = open work.
export const PLAN_STATUSES = ['pending', 'in_progress', 'completed', 'blocked'];

/** Char cap for one step; longer crowds out the real work. */
export const STEP_CHARS = 200;
/** Max steps; beyond this, split into several tasks rather than one giant table. */
export const MAX_STEPS = 200;

/**
 * Validate and normalise the plan a model sends.
 *
 * Returns `{ plan }` or `{ error }`. Rules: at least one step; at most one
 * in_progress; blocked means this needs something from the user.
 */
export function normalizePlan(raw) {
  const items = raw?.plan;
  if (!Array.isArray(items) || items.length === 0) return { error: 'EMPTY_PLAN: 至少给一条步骤' };
  if (items.length > MAX_STEPS) return { error: `TOO_MANY_STEPS: 最多 ${MAX_STEPS} 条` };
  const normalized = [];
  for (const item of items) {
    const step = typeof item?.step === 'string' ? item.step.trim() : '';
    if (!step) return { error: 'EMPTY_STEP: 每一步都要有文字' };
    if (step.length > STEP_CHARS) return { error: `STEP_TOO_LONG: 单步不超过 ${STEP_CHARS} 字` };
    if (!PLAN_STATUSES.includes(item?.status)) return { error: `BAD_STATUS: ${String(item?.status)}` };
    normalized.push({
      step,
      status: item.status,
      ...(typeof item?.note === 'string' && item.note.trim() ? { note: item.note.trim().slice(0, STEP_CHARS) } : {}),
    });
  }
  if (normalized.filter(item => item.status === 'in_progress').length > 1) {
    return { error: 'MULTIPLE_IN_PROGRESS: 同一时刻只能有一项在 doing' };
  }
  return {
    plan: {
      ...(typeof raw?.explanation === 'string' && raw.explanation.trim() ? { explanation: raw.explanation.trim().slice(0, STEP_CHARS) } : {}),
      items: normalized,
    },
  };
}

/** Steps not done and not waiting on the user — the work still to do. */
export function openSteps(plan) {
  return (plan?.items ?? []).filter(item => item.status === 'pending' || item.status === 'in_progress');
}

/** How many steps are done — used to decide whether this turn made progress. */
export function completedCount(plan) {
  return (plan?.items ?? []).filter(item => item.status === 'completed').length;
}

/**
 * All open steps are blocked: stopping it again is pointless — it is waiting on
 *
 * the user, not slacking.
 */
export function stuckOnUser(plan) {
  const unfinished = (plan?.items ?? []).filter(item => item.status !== 'completed');
  return unfinished.length > 0 && unfinished.every(item => item.status === 'blocked');
}

/** What comes next: continue the in_progress step, else the first pending one. */
export function nextStep(plan) {
  const open = openSteps(plan);
  return (open.find(item => item.status === 'in_progress') ?? open[0])?.step ?? '';
}

/** Wrap-up nudge injected for the model; the count is what tells it not to stop. */
export function planDigest(plan) {
  const items = plan?.items ?? [];
  if (!items.length) return '';
  const open = openSteps(plan);
  const done = completedCount(plan);
  const blocked = items.filter(item => item.status === 'blocked').length;
  const lines = items.map((item, index) => `${index + 1}. [${item.status === 'completed' ? 'x' : item.status === 'blocked' ? '!' : ' '}] ${item.step}`);
  return [
    `清单 ${done}/${items.length} 已完成${blocked ? `，${blocked} 条在等用户` : ''}。`,
    open.length ? `还剩 ${open.length} 条没做：已经做完的就标 completed，没做完的接着做，不要停下来汇报。` : '没有剩余步骤。',
    lines.join('\n'),
  ].join('\n');
}

/** Restore the plan from JSON on disk; bad data counts as none — a dirty file must not block the task. */
export function parsePlan(text) {
  try {
    const parsed = JSON.parse(text);
    const { plan } = normalizePlan(parsed);
    return plan ?? null;
  } catch {
    return null;
  }
}
