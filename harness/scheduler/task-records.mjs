// Keep history projection independent of persistence and platform-specific controls.
export function taskPage(source, now, canTrigger, { offset = 0, limit = 50, attentionOnly = false } = {}) {
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('INVALID_TASK_PAGE');
  const group = t => t.status === 'running' ? 0 : t.status === 'pending' ? 1 : 2;
  const date = t => Number.isFinite(Date.parse(t.dueAt)) ? Date.parse(t.dueAt) : Infinity;
  // Polling needs only actionable cards, including ones beyond the first history page.
  const tasks = attentionOnly
    ? source.filter(t => ['waiting_approval', 'waiting_environment', 'needs_verification', 'budget_exhausted'].includes(t.status))
    : [...source];
  tasks.sort((a, b) => group(a) - group(b) || (date(a) === date(b) ? 0 : date(a) < date(b) ? -1 : 1) || String(a.id).localeCompare(String(b.id)));
  const fields = ['approvalDeviceId', 'revision', 'id', 'kind', 'title', 'text', 'dueAt', 'repeatMinutes', 'status', 'attempts', 'runs', 'lastRunStatus', 'nextAttemptAt', 'deliveryStatus'];
  return { now: new Date(now).toISOString(), scope: 'current', total: tasks.length,
    nextOffset: offset + limit < tasks.length ? offset + limit : null,
    tasks: tasks.slice(offset, offset + limit).map(task => {
      const projected = Object.fromEntries(fields.filter(key => task[key] !== undefined).map(key => [key, task[key]]));
      // The reminder destination must be visible to the UI, or the user cannot see or change it.
      // Channel and session id only, no credentials.
      if (task.target) projected.target = { ...task.target };
      if (task.origin) projected.origin = { ...task.origin };
      const deliveryStatus = task.deliveryStatus ?? task.delivery?.status;
      if (typeof deliveryStatus === 'string') projected.deliveryStatus = deliveryStatus;
      if (typeof task.result === 'string') {
        projected.result = task.result.slice(0, 2000);
        projected.resultTruncated = task.result.length > 2000;
      } else projected.resultTruncated = false;
      if (task.execution?.pending) projected.approval = { ...task.execution.pending };
      if (!attentionOnly && task.history?.length) projected.history = task.history;
      if (canTrigger && !attentionOnly) {
        if (canTrigger(task)) projected.canTrigger = true;
        if (task.undelivered && task.deliveryStatus === 'failed' && ['pending','completed'].includes(task.status)) projected.canResend = true;
      }
      return projected;
    }),
  };
}

export function recordAttempt(task, now) {
  // Keep provider bodies, queries and credentials out of the shared history.
  const issues = [...new Set((task.toolErrors || []).map(({tool, message}) => {
    const codes = String(message).match(/(?:Exa|Bing|DuckDuckGo|DeepSeek|Anthropic)=(?:HTTP_\d{3}|CHALLENGE|NETWORK|TIMEOUT|NO_RESULT|RATE_LIMIT)|HTTP \d{3}/g);
    return [tool, ...(codes || [])].join(' ');
  }))].slice(0, 6);
  const entry = { at:new Date(now).toISOString(), dueAt:task.dueAt, run:task.runs || 0,
    status:task.status === 'pending' ? task.lastRunStatus : task.status,
    delivery:task.deliveryStatus, error:task.lastError?.code,
    reason:task.lastError?.message, issues };
  task.history = [entry, ...(task.history || []).slice(0, 11)];
}
