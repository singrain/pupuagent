import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { readJson, writeJson } from './store.mjs';

// Finished tasks and unread notices stay in the live file only up to these
// limits; anything older moves to tasks-archive.json instead of being dropped.
export const TASK_HISTORY_LIMIT = 200;
export const EVENT_HISTORY_LIMIT = 50;
// The archive is the terminal store, but it must not grow without bound either.
// What it drops is counted inside the archive itself so the loss is never silent.
export const ARCHIVE_TASK_LIMIT = 5000;
export const ARCHIVE_EVENT_LIMIT = 2000;
// Unread notices older than this are archived instead of being replayed at every
// launch, so a long absence cannot produce a wall of stale notifications.
export const NOTICE_MAX_AGE_DAYS = 30;

const ARCHIVE_SCHEMA_VERSION = 3;

function emptyArchive() {
  return { schemaVersion: ARCHIVE_SCHEMA_VERSION, tasks: [], events: [],
    pruned: { tasks: 0, events: 0, tasksAt: null, eventsAt: null },
    cursor: 0, pending: { tasks: [], events: [] } };
}

// Older archives carry no ordinals and no migration memory. Give every stored item a
// stable ordinal in its existing order, which is oldest first.
function normalizeArchive(saved) {
  const archive = emptyArchive();
  if (!saved) return archive;
  archive.tasks = Array.isArray(saved.tasks) ? saved.tasks : [];
  archive.events = Array.isArray(saved.events) ? saved.events : [];
  archive.pruned = { ...archive.pruned, ...(saved.pruned || {}) };
  // schema 2 kept a capped id list here; it cannot be translated into ordinals, so it
  // is dropped. A crash-retry across that one migration may re-offer those ids once.
  archive.pending = { tasks: saved.pending?.tasks || [], events: saved.pending?.events || [] };
  archive.cursor = Number.isInteger(saved.cursor) ? saved.cursor : 0;
  for (const key of ['tasks', 'events']) {
    for (const item of archive[key]) {
      if (Number.isInteger(item.archivedOrder)) archive.cursor = Math.max(archive.cursor, item.archivedOrder);
      else item.archivedOrder = ++archive.cursor;
    }
  }
  return archive;
}

// "Newest" is a property of the record, not of when a retry happened to merge it.
// Ids retired by a migration that has not yet been committed to the live file are
// remembered in full, so re-offering the same batch cannot re-add or re-count them.
function mergeArchive(archive, key, incoming) {
  const known = new Set(archive[key].map(item => item.id));
  const pending = new Set(archive.pending[key]);
  for (const item of incoming) {
    if (known.has(item.id) || pending.has(item.id)) continue;
    archive[key].push(item);
    known.add(item.id);
  }
}

// Keep the newest entries up to each limit, record what was retired and when, and
// remember the retired ids until the live file confirms the migration committed.
function enforceArchiveLimits(archive, limits = { tasks: ARCHIVE_TASK_LIMIT, events: ARCHIVE_EVENT_LIMIT }) {
  for (const [key, limit] of [['tasks', limits.tasks], ['events', limits.events]]) {
    const list = archive[key].slice().sort((a, b) => (a.archivedOrder || 0) - (b.archivedOrder || 0));
    if (list.length <= limit) {
      archive[key] = list;
      continue;
    }
    const drop = list.slice(0, list.length - limit);
    archive[key] = list.slice(list.length - limit);
    archive.pruned[key] = (archive.pruned[key] || 0) + drop.length;
    archive.pruned[`${key}At`] = new Date().toISOString();
    archive.pending[key] = [...archive.pending[key], ...drop.map(item => item.id)];
  }
  return archive;
}

export class Scheduler {
  constructor(root, { now = () => Date.now(), execute, notify, onActivity, archiveLimits } = {}) {
    this.saving = Promise.resolve(); this.root = root; this.path = join(root, 'tasks.json'); this.now = now; this.execute = execute; this.notify = notify; this.onActivity = onActivity;
    // Caps are injectable so tests — and a future setting — can use small numbers.
    this.archiveLimits = { tasks: archiveLimits?.tasks ?? ARCHIVE_TASK_LIMIT, events: archiveLimits?.events ?? ARCHIVE_EVENT_LIMIT };
    this.tasks = []; this.events = []; this.running = false;
  }
  async init() {
    const saved = await readJson(this.path, { tasks: [], events: [] });
    this.tasks = saved.tasks; this.events = saved.events;
    // Never repeat a potentially side-effecting action interrupted by termination.
    for (const task of this.tasks.filter(t => t.status === 'running')) {
      if (task.kind === 'reminder') { task.status = 'pending'; continue; }
      task.status = 'failed'; task.result = '上次执行被中断，未自动重做。你可以重新安排。';
      this.events.push(this.event(task, task.result));
    }
    await this.save();
  }
  async prune() {
    const path = join(this.root, 'tasks-archive.json');
    const archive = normalizeArchive(await readJson(path, null));
    // Pending ids only exist to make an interrupted migration recognisable. Once the
    // live file no longer holds them, that migration committed and they can be dropped.
    const liveIds = new Set([...this.tasks.map(task => task.id), ...this.events.map(event => event.id)]);
    const keepPending = ids => (ids || []).filter(id => liveIds.has(id));
    const pending = { tasks: keepPending(archive.pending.tasks), events: keepPending(archive.pending.events) };
    const pendingShrank = pending.tasks.length !== archive.pending.tasks.length
      || pending.events.length !== archive.pending.events.length;
    archive.pending = pending;

    const cutoff = this.now() - NOTICE_MAX_AGE_DAYS * 86400000;
    // Notices past their age limit are archived rather than replayed at launch.
    // An entry with no usable timestamp is kept rather than treated as ancient:
    // synthetic or legacy records must not be mass-expired by a missing field.
    const expired = this.events.filter(event => {
      const created = Date.parse(event.createdAt || '');
      return Number.isFinite(created) && created < cutoff;
    });
    const fresh = this.events.filter(event => !expired.includes(event));
    const finished = this.tasks.filter(task => !['pending', 'running'].includes(task.status));
    const obsoleteTasks = finished.length > TASK_HISTORY_LIMIT ? finished.slice(0, finished.length - TASK_HISTORY_LIMIT) : [];
    const obsoleteEvents = [...expired, ...(fresh.length > EVENT_HISTORY_LIMIT ? fresh.slice(0, fresh.length - EVENT_HISTORY_LIMIT) : [])];
    if (!obsoleteTasks.length && !obsoleteEvents.length) {
      // A committed migration leaves stale ids behind; persist the shrink so the
      // memory cannot outlive the migration it belongs to.
      if (pendingShrank) await writeJson(path, archive);
      return false;
    }
    // The ordinal is the record's stable position: assigned once, kept across retries.
    // Arrival order must never decide what counts as newest.
    for (const item of [...obsoleteTasks, ...obsoleteEvents]) {
      if (!Number.isInteger(item.archivedOrder)) item.archivedOrder = ++archive.cursor;
    }
    // A crash between the archive and live writes presents the same records again
    // on the next run; mergeArchive keeps that retry idempotent.
    mergeArchive(archive, 'tasks', obsoleteTasks);
    mergeArchive(archive, 'events', obsoleteEvents);
    // The archive is bounded; what it retires is counted, timestamped and remembered.
    enforceArchiveLimits(archive, this.archiveLimits);
    await writeJson(path, archive);
    const taskIds = new Set(obsoleteTasks.map(task => task.id));
    const eventIds = new Set(obsoleteEvents.map(event => event.id));
    this.tasks = this.tasks.filter(task => !taskIds.has(task.id));
    this.events = this.events.filter(event => !eventIds.has(event.id));
    return true;
  }
  save() {
    // Serialize the entire read/archive/write transaction, not just each JSON write.
    const saving = this.saving.catch(() => {}).then(async () => {
      await this.prune();
      await writeJson(this.path, { schemaVersion: 1, tasks: this.tasks, events: this.events });
    });
    this.saving = saving;
    return saving;
  }
  event(task, text) { return { id: randomUUID(), taskId: task.id, kind: task.kind, title: task.title, text, createdAt: new Date(this.now()).toISOString() }; }
  async create({ kind, title, text, dueAt, repeatMinutes }) {
    if (!['reminder', 'action'].includes(kind)) throw new Error('任务类型必须是 reminder 或 action。');
    if (typeof title !== 'string' || !title.trim()) throw new Error('任务标题不能为空。');
    if (title.length > 100) throw new Error('任务标题不能超过100字。');
    if (typeof text !== 'string' || !text.trim()) throw new Error('任务内容不能为空。');
    if (text.length > 4000) throw new Error('任务内容不能超过4000字。');
    if (typeof dueAt !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(dueAt)) throw new Error('任务时间必须包含时区，例如 +08:00 或 Z。请先查询当前时间。');
    const due = Date.parse(dueAt);
    if (!Number.isFinite(due)) throw new Error('任务时间无法解析，请使用 ISO 日期时间。');
    if (due < this.now() - 1000) throw new Error('任务时间已过去，请查询当前时间后重新计算。');
    if (repeatMinutes != null && (!Number.isInteger(repeatMinutes) || repeatMinutes < 1 || repeatMinutes > 525600)) throw new Error('重复间隔必须是1至525600之间的整数分钟。');
    const task = { id: randomUUID(), kind, title: title.trim(), text: text.trim(), dueAt: new Date(due).toISOString(),
      repeatMinutes: repeatMinutes || null, status: 'pending', createdAt: new Date(this.now()).toISOString() };
    this.tasks.push(task); await this.save(); return task;
  }
  async cancel(id) {
    const task = this.tasks.find(t => t.id === id);
    if (!task || task.status !== 'pending') throw new Error('没有找到待执行任务；正在执行的任务请用停止按钮中止。');
    task.status = 'cancelled'; await this.save(); return task;
  }
  list() { return this.tasks.map(({ id, kind, title, text, dueAt, repeatMinutes, status, result }) => ({ id, kind, title, text, dueAt, repeatMinutes, status, result })); }
  // Browsing the archive: counts first, then the most recently archived tasks.
  // Dropped-because-of-the-limit numbers travel with the archive, so a bounded
  // archive can still tell the user that something was retired.
  async listForAgent({ includeArchived = false, limit = 50 } = {}) {
    const active = this.list();
    if (!includeArchived) return active;
    const saved = await readJson(join(this.root, 'tasks-archive.json'), null);
    if (!saved) return { active, archived: { tasks: 0, events: 0, pruned: { tasks: 0, events: 0 }, recent: [] } };
    const archive = normalizeArchive(saved);
    const size = Math.min(Math.max(Number(limit) || 50, 1), 200);
    return { active,
      archived: { tasks: archive.tasks.length, events: archive.events.length,
        pruned: { tasks: archive.pruned.tasks || 0, events: archive.pruned.events || 0,
          tasksAt: archive.pruned.tasksAt || null, eventsAt: archive.pruned.eventsAt || null },
        recent: archive.tasks.slice(-size).reverse()
          .map(({ id, kind, title, dueAt, status, result }) => ({ id, kind, title, dueAt, status, result })) } };
  }
  async ack(id) { this.events = this.events.filter(e => e.id !== id); await this.save(); }
  async runDue() {
    if (this.running) return;
    const task = this.tasks.filter(t => t.status === 'pending' && Date.parse(t.dueAt) <= this.now()).sort((a,b) => Date.parse(a.dueAt)-Date.parse(b.dueAt))[0];
    if (!task) return;
    this.running = true; task.status = 'running'; this.onActivity?.(true);
    try {
      await this.save();
      try {
        task.result = task.kind === 'reminder' ? `到时间啦：${task.text}` : `「${task.title}」已完成：\n${await this.execute(task)}`;
        task.status = 'completed';
      } catch { task.status = 'failed'; task.result = `「${task.title}」没能完成。可能是连接、文件授权或执行过程出了问题；没有标记为成功。`; }
      const event = this.event(task, task.result);
      this.events.push(event);
      task.lastRunStatus = task.status;
      if (task.repeatMinutes) {
        const step = task.repeatMinutes * 60000, previous = Date.parse(task.dueAt);
        task.dueAt = new Date(previous + (Math.floor((this.now() - previous) / step) + 1) * step).toISOString();
        task.status = 'pending';
      }
      await this.save();
      this.notify?.(event);
    } finally { this.running = false; this.onActivity?.(false); }
  }
  tools() {
    const content = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], details: {} });
    return [
      { name: 'current_time', label: '查询当前时间', description: '查询真实当前时间，创建定时任务或计算相对时间前先调用；返回 UTC 和用户时区的时间。',
        parameters: Type.Object({}), execute: async () => content({ now: new Date(this.now()).toISOString(), timeZone: this.timeZone || 'Asia/Shanghai', local: new Date(this.now()).toLocaleString('sv-SE', { timeZone: this.timeZone || 'Asia/Shanghai' }) }) },
      { name: 'schedule_task', label: '安排任务', description: '用户要求定时提醒或自动执行时保存任务。reminder 到点直接弹提醒；action 到点调用 PI 执行，完成或失败弹结果。app 运行时执行，重启后补执行过期的一次任务。重复周期按固定分钟计算。时间必须含时区。',
        parameters: Type.Object({ kind: Type.Union([Type.Literal('reminder'), Type.Literal('action')]), title: Type.String(), text: Type.String(), dueAt: Type.String(), repeatMinutes: Type.Optional(Type.Integer()) }),
        execute: async (_id, args) => content(await this.create(args)) },
      { name: 'list_tasks', label: '查看任务', description: '查看应用内保存的定时任务和状态。includeArchived 为 true 时额外返回归档摘要（归档总数、因上限淘汰数、淘汰时间）与最近的归档任务。', parameters: Type.Object({ includeArchived: Type.Optional(Type.Boolean()), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }), execute: async (_id, args) => content(await this.listForAgent(args)) },
      { name: 'cancel_task', label: '取消任务', description: '取消用户指定的待执行任务。先查询真实任务 ID，不要猜测。', parameters: Type.Object({ id: Type.String() }), execute: async (_id, { id }) => content(await this.cancel(id)) },
    ];
  }
}
