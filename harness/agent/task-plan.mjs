// 多步骤任务的清单。
//
// 之前判断「做完没」靠另起一次模型调用去猜：它只看得到最近十几条消息，看不到
// 用户那份几十条的文档里还剩什么，于是很容易判 completed。清单把这件事变成算术：
// 还剩几条没勾，就还有几件事没做。
export const PLAN_STATUSES = ['pending', 'in_progress', 'completed', 'blocked'];

/** 一条步骤的文字上限。太长会挤掉真正的工作内容。 */
export const STEP_CHARS = 200;
/** 清单条数上限。再多就该先拆成几个任务，而不是一张巨表。 */
export const MAX_STEPS = 200;

/**
 * 校验并规范化模型传来的清单。
 *
 * 返回 `{ plan }` 或 `{ error }`。规矩：至少一条；允许一条 in_progress；其他状态
 * 随意；blocked 表示「这一步要用户给东西，不是我能做完的」。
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

/** 还没做完、也不是「等用户」的那些步骤。真正要干的活。 */
export function openSteps(plan) {
  return (plan?.items ?? []).filter(item => item.status === 'pending' || item.status === 'in_progress');
}

/** 做完了几条。用来判断这一轮到底有没有推进。 */
export function completedCount(plan) {
  return (plan?.items ?? []).filter(item => item.status === 'completed').length;
}

/**
 * 所有没勾完的都被标成了 blocked。
 *
 * 这时继续拦没有意义——模型做不下去是因为缺用户的东西，不是偷懒。
 */
export function stuckOnUser(plan) {
  const unfinished = (plan?.items ?? []).filter(item => item.status !== 'completed');
  return unfinished.length > 0 && unfinished.every(item => item.status === 'blocked');
}

/** 下一步该干什么：优先接上 in_progress，否则取第一条 pending。 */
export function nextStep(plan) {
  const open = openSteps(plan);
  return (open.find(item => item.status === 'in_progress') ?? open[0])?.step ?? '';
}

/** 注入给模型的收尾提示。带上剩余条数，它才知道不能停。 */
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

/** 从磁盘上的 JSON 恢复清单。坏数据当没有，不能让一段脏文件挡住整个任务。 */
export function parsePlan(text) {
  try {
    const parsed = JSON.parse(text);
    const { plan } = normalizePlan(parsed);
    return plan ?? null;
  } catch {
    return null;
  }
}
