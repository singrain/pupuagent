import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { readJson, writeJson } from './store.mjs';

// Finished tasks and unread notices stay in the live file only up to these
// limits; anything older moves to tasks-archive.json instead of being dropped.
export const TASK_HISTORY_LIMIT = 200;
export const EVENT_HISTORY_LIMIT = 50;
// Unread notices older than this are archived instead of being replayed at every
// launch, so a long absence cannot produce a wall of stale notifications.
export const NOTICE_MAX_AGE_DAYS = 30;

// The archive is lossless: records are moved there and are never evicted from it.
// Merging by id is what makes an interrupted save idempotent — an id that is already
// stored is skipped, so a retry can neither duplicate nor drop a record.
const mergeById = (existing, added) => [...new Map([...existing, ...added].map(item => [item.id, item])).values()];

export class Scheduler {
  constructor(root, { now = () => Date.now(), execute, notify, onActivity } = {}) {
    this.saving = Promise.resolve(); this.root = root; this.path = join(root, 'tasks.json'); this.now = now; this.execute = execute; this.notify = notify; this.onActivity = onActivity;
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
    const cutoff = this.now() - NOTICE_MAX_AGE_DAYS * 86400000;
    // Notices past their age limit are archived rather than replayed at launch; they
    // are kept, not discarded.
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
    if (!obsoleteTasks.length && !obsoleteEvents.length) return false;
    const taskIds = new Set(obsoleteTasks.map(task => task.id));
    const eventIds = new Set(obsoleteEvents.map(event => event.id));
    const path = join(this.root, 'tasks-archive.json');
    const archive = await readJson(path, { tasks: [], events: [] });
    // The archive is written before the live file, so an interrupted save can leave the
    // same ids in both. Merging by id makes that retry idempotent, and because the
    // archive never evicts anything, a record can neither come back nor disappear.
    archive.tasks = mergeById(Array.isArray(archive.tasks) ? archive.tasks : [], obsoleteTasks);
    archive.events = mergeById(Array.isArray(archive.events) ? archive.events : [], obsoleteEvents);
    await writeJson(path, archive);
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
  event(task, text) { return { id: randomUUID(), taskId: task.id, kind: task.kind, completed: task.status === 'completed', title: task.title, text, createdAt: new Date(this.now()).toISOString() }; }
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
  // Browsing the archive: counts first, then the most recently archived tasks. The
  // archive is lossless, so there is nothing retired to report.
  async listForAgent({ includeArchived = false, limit = 50 } = {}) {
    const active = this.list();
    if (!includeArchived) return active;
    const saved = await readJson(join(this.root, 'tasks-archive.json'), null);
    const tasks = Array.isArray(saved?.tasks) ? saved.tasks : [];
    const events = Array.isArray(saved?.events) ? saved.events : [];
    const size = Math.min(Math.max(Number(limit) || 50, 1), 200);
    return { active,
      archived: { tasks: tasks.length, events: events.length,
        recent: tasks.slice(-size).reverse()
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
      { name: 'list_tasks', label: '查看任务', description: '查看应用内保存的定时任务和状态。includeArchived 为 true 时额外返回归档总条数与最近的归档任务；归档是无损的，不淘汰历史。', parameters: Type.Object({ includeArchived: Type.Optional(Type.Boolean()), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }), execute: async (_id, args) => content(await this.listForAgent(args)) },
      { name: 'cancel_task', label: '取消任务', description: '取消用户指定的待执行任务。先查询真实任务 ID，不要猜测。', parameters: Type.Object({ id: Type.String() }), execute: async (_id, { id }) => content(await this.cancel(id)) },
    ];
  }
}
