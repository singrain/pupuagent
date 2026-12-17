/// Record a scheduled task outcome into the conversation the user will reply in.
///
/// Prefer the session that created the task; if that session is gone (or a quick
/// reminder was created without one), fall back to the active/default visible chat.
/// Never write into a task session: those are read-only execution logs.
export async function recordScheduledNotice(history, task, event, append = null) {
  const { items, activeId, defaultId } = await history.inventory();
  const usable = id => id && items.some(s => s.id === id && s.kind !== 'task');
  const sessionId = [task?.ownerSessionId, activeId, defaultId, ...items.filter(s => s.kind !== 'task').map(s => s.id)]
    .find(usable);
  if (!sessionId) return null;
  const payload = { eventId: event.id, taskId: event.taskId, kind: event.kind,
    title: event.title, text: event.text, createdAt: event.createdAt };
  return append ? append(sessionId, payload) : history.appendScheduledNotice(sessionId, payload);
}
