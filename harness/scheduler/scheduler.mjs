import { taskSuspension } from '../computer/desktop-state.mjs';
import { decideTask, taskVersion, suspension } from './scheduled-execution.mjs';
import { tr, currentLocale, withLocale } from '../localization.mjs';
import { jsonToolResult as content } from '../tool-result.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { readJson, writeJson } from '../store.mjs';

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

// An occurrence may end only after every dispatched action has a known outcome.
function unresolved(execution) {
  return !!(execution?.pending || execution?.verification?.length ||
    Object.values(execution?.records || {}).some(r => r.state !== 'returned') ||
    Object.values(execution?.actionScopes || {}).some(state => state !== 'returned'));
}

export class Scheduler {
  constructor(root, { headless = false, now = () => Date.now(), execute, notify, onActivity, prepareDelivery, deliver, deliveryStatus, sendToChat, bindings, findBinding, recordEvent, canRun = () => true } = {}) {
    this.headless = headless;
    this.canRun = canRun; this.saving = Promise.resolve(); this.root = root; this.path = join(root, 'tasks.json'); this.now = now; this.execute = execute; this.notify = notify; this.onActivity = onActivity; this.prepareDelivery = prepareDelivery; this.deliver = deliver; this.deliveryStatus = deliveryStatus; this.sendToChat = sendToChat; this.bindings = bindings; this.findBinding = findBinding; this.recordEvent = recordEvent;
    this.tasks = []; this.events = []; this.running = false;
  }
  async init() {
    const saved = await readJson(this.path, { tasks: [], events: [] });
    this.tasks = saved.tasks; this.events = saved.events;
    // Never repeat a potentially side-effecting action interrupted by termination.
    for (const task of this.tasks.filter(t => t.status === 'running')) {
      if (this.headless && task.outbound) {
        // A crash after dispatch is ambiguous. Finish locally without another send.
        task.status = 'pending';
        task.nextAttemptAt = new Date(this.now()).toISOString();
        continue;
      }
      if (task.execution?.activeSince) {
        // Offline time after a crash is not work against the next slice's budget.
        const through = this.headless ? task.execution.activeThrough ?? task.execution.activeSince : this.now();
        task.execution.spentMs += Math.max(0, through - task.execution.activeSince);
        delete task.execution.activeThrough;
        delete task.execution.activeSince;
      }
      if (task.execution?.pending?.status === 'pending' && !Object.values(task.execution.records).some(r => ['started', 'unknown'].includes(r.state))) {
        task.status = task.execution.pending.kind; continue;
      }
      if (['reminder', 'codex_notify'].includes(task.kind)) { task.status = 'pending'; continue; }
      const uncertain = unresolved(task.execution);
      if (!uncertain && task.kind === 'action' && task.checkpoint?.sideEffectStarted === false && (task.attempts || 0) < 4) {
        task.status = 'pending'; task.nextAttemptAt = new Date(this.now() + 30000).toISOString(); task.lastRunStatus = 'retrying'; continue;
      }
      task.status = task.execution ? 'needs_verification' : 'failed'; if (task.execution) task.execution.stopped = true; task.result = tr("上次执行被中断，未自动重做。你可以重新安排。");
      this.recordAttempt(task);
      if (task.kind !== 'action') this.events.push(this.event(task, task.result));
    }
    await this.save();
  }
  // In-memory projection only. Never save/prune/execute while answering a UI query.
  listTasks({ offset = 0, limit = 50, attentionOnly = false } = {}) {
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('INVALID_TASK_PAGE');
    const group = t => t.status === 'running' ? 0 : t.status === 'pending' ? 1 : 2;
    const date = t => Number.isFinite(Date.parse(t.dueAt)) ? Date.parse(t.dueAt) : Infinity;
    // Polling needs only actionable cards, including ones beyond the first history page.
    const tasks = attentionOnly
      ? this.tasks.filter(t => ['waiting_approval', 'waiting_environment', 'needs_verification', 'budget_exhausted'].includes(t.status))
      : [...this.tasks];
    tasks.sort((a, b) => group(a) - group(b) || (date(a) === date(b) ? 0 : date(a) < date(b) ? -1 : 1) || String(a.id).localeCompare(String(b.id)));
    const fields = ['approvalDeviceId', 'revision', 'id', 'kind', 'title', 'text', 'dueAt', 'repeatMinutes', 'status', 'attempts', 'runs', 'lastRunStatus', 'nextAttemptAt', 'deliveryStatus'];
    return { now: new Date(this.now()).toISOString(), scope: 'current', total: tasks.length,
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
        if (this.headless && !attentionOnly) {
          projected.canTrigger = this.canTrigger(task);
        }
        return projected;
      }),
    };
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
    const finished = this.tasks.filter(task => !['pending', 'running', 'waiting_approval', 'waiting_environment', 'needs_verification', 'budget_exhausted'].includes(task.status));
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
      if (this.headless) {
        for (const task of this.tasks) {
          if (task.execution?.activeSince) task.execution.activeThrough = this.now();
        }
      }
      await this.prune();
      await writeJson(this.path, { schemaVersion: 1, tasks: this.tasks, events: this.events });
    });
    this.saving = saving;
    return saving;
  }
  event(task, text) { return { id: randomUUID(), taskId: task.id, kind: task.kind, completed: task.status === 'completed', title: task.title, text, createdAt: new Date(this.now()).toISOString(), ownerSessionId: task.ownerSessionId || null }; }
  async create({ kind, title, text, dueAt, repeatMinutes, deliveryChannel }, context = {}) {
    if (!['reminder', 'action', 'codex_notify'].includes(kind)) throw new Error('任务类型必须是 reminder、action 或 codex_notify。');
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
      repeatMinutes: repeatMinutes || null, locale: currentLocale(), revision: 1, ownerSessionId: context.sessionId || null, status: 'pending', createdAt: new Date(this.now()).toISOString() };
    // Where it goes back: default is where it was created. Channel-created keeps the
    // session; Mac-created is local. deliveryChannel lets the user switch later; local = this machine only.
    const origin = context.channel && context.channel.channelId
      ? { channelId: context.channel.channelId, chatKey: context.channel.chatKey || '', chatType: context.channel.chatType || 'single' }
      : { channelId: 'local' };
    task.target = deliveryChannel === 'local' ? { channelId: 'local' } : { ...origin };
    task.origin = { ...origin };
    if (kind === 'codex_notify') {
      if (!this.prepareDelivery || !this.deliver) throw new Error('尚未绑定可靠的 Codex 通知通道。');
      task.deliveryRoute = await this.prepareDelivery(context);
    }
    this.tasks.push(task); await this.save(); return task;
  }
  async cancel(id) {
    const task = this.tasks.find(t => t.id === id);
    if (!task || !['pending', 'waiting_approval', 'waiting_environment', 'needs_verification', 'budget_exhausted'].includes(task.status)) throw new Error('没有找到待执行任务；正在执行的任务请用停止按钮中止。');
    if (task.outbound) { delete task.outbound; task.deliveryStatus = 'failed'; }
    task.status = 'cancelled'; if (task.execution) task.execution.stopped = true; await this.save(); return task;
  }
  async decision(input, deviceId = null) { return decideTask(this, input, deviceId); }

  /// Change a task's reminder destination (chosen on the task page).
  ///
  /// Options = local + every bound channel session: a Mac-created reminder can move to
  /// the phone and back. Unbound channels are not offered — guessing could hit someone else.
  async setChannel(id, channelId, chatKey, { pendingReminderOnly = false } = {}) {
    const task = this.tasks.find(t => t.id === id);
    if (!task) throw new Error('TASK_NOT_FOUND');
    if (!['local', 'wecom', 'weixin', 'feishu'].includes(channelId)) throw new Error('INVALID_CHANNEL');
    if (task.kind === 'codex_notify') throw new Error('TASK_KIND_FIXED');
    const checkTarget = () => {
      if (task.outbound) throw new Error('TASK_CHANGED');
      if (pendingReminderOnly && (task.kind !== 'reminder' || task.status !== 'pending' || !this.tasks.includes(task))) {
        throw new Error('TASK_CHANGED');
      }
    };
    checkTarget();
    if (channelId === 'local') task.target = { channelId: 'local' };
    else {
      const key = chatKey || (task.origin?.channelId === channelId ? task.origin.chatKey : '');
      const binding = this.findBinding ? await this.findBinding(channelId, key) : null;
      if (!binding) throw new Error('NO_SESSION_FOR_CHANNEL');
      checkTarget();
      task.target = { channelId, chatKey: binding.chatKey, chatType: String(binding.chatKey).startsWith('group:') ? 'group' : 'single' };
    }
    task.revision = (task.revision || 1) + 1;
    await this.save();
    return task;
  }

  /// Task-page channel options: local + each bound session; only those that can really deliver.
  async deliveryOptions() {
    const options = [{ channelId: 'local', label: tr('本机') }];
    const bindings = this.bindings ? await this.bindings() : [];
    for (const item of bindings) {
      const group = String(item.chatKey).startsWith('group:');
      options.push({ channelId: item.channelId, chatKey: item.chatKey, chatType: group ? 'group' : 'single',
        label: `${channelLabel(item.channelId)} · ${group ? tr('群聊') : (item.userId || tr('对话'))}` });
    }
    return options;
  }

  /// Where a due reminder is actually delivered.
  ///
  /// A channel target is pushed to (single chat uses userid as chatid). If the push
  /// fails, fall back to a local reminder that says where it was meant to go and why it
  /// failed — never a silent downgrade.
  async deliverReminder(task) {
    const text = tr("到时间啦：{0}", [task.text]);
    const target = task.target || { channelId: 'local' };
    if (!target.channelId || target.channelId === 'local') return text;
    if (!this.sendToChat) return tr("{0}\n\n（原定发到{1}，但该渠道未接入，改在本机提醒。）", [text, channelLabel(target.channelId)]);
    let outcome;
    try {
      outcome = await this.sendToChat({ channelId: target.channelId, chatKey: target.chatKey, content: text });
    } catch (error) {
      outcome = { ok: false, reason: 'SEND_FAILED' };
    }
    if (outcome?.ok) return tr("{0}\n\n（已发到{1}）", [text, channelLabel(target.channelId)]);
    return tr("{0}\n\n（原定发到{1}，没发出去：{2}，改在本机提醒。）", [text, channelLabel(target.channelId), failureText(outcome?.reason)]);
  }
  /// Action results also go back to where the task was created.
  ///
  /// Reminders used to be the only thing pushed back: a phone-created action ran on the
  /// Mac and left its result there — the phone saw nothing. Failures were just as silent.
  async deliverOutcome(task, text) {
    const target = task.target || { channelId: 'local' };
    if (!target.channelId || target.channelId === 'local') return text;
    task.deliveryStatus = 'failed';
    if (!this.sendToChat) return tr("{0}\n\n（原定发到{1}，但该渠道未接入，结果留在本机任务里。）", [text, channelLabel(target.channelId)]);
    let outcome;
    try {
      outcome = await this.sendToChat({ channelId: target.channelId, chatKey: target.chatKey, content: text });
    } catch (error) {
      outcome = { ok: false, reason: 'SEND_FAILED' };
    }
    if (outcome?.ok) {
      task.deliveryStatus = 'received';
      return tr("{0}\n\n（已发到{1}）", [text, channelLabel(target.channelId)]);
    }
    return tr("{0}\n\n（原定发到{1}，没发出去：{2}，结果留在本机任务里。）", [text, channelLabel(target.channelId), failureText(outcome?.reason)]);
  }
  /// Say what failed: which kind, which tool, which run. A bare see-the-task-session
  /// with attempts reset on repeats looked like it never ran.
  async failureResult(task) {
    const notes = [];
    const toolErrors = Array.isArray(task.toolErrors) ? task.toolErrors : [];
    if (toolErrors.length) {
      const last = toolErrors.slice(-3).map(e => (e.message ? `${e.tool}（${e.message}）` : e.tool)).join('；');
      notes.push(tr("工具报错：{0}", [last]));
    }
    if ((task.runs || 0) > 1) notes.push(tr("这是第 {0} 次执行", [task.runs]));
    const text = tr("「{0}」没能完成：{1}。已执行的操作不会自动重做。", [task.title, tr(task.lastError.message)]);
    return notes.length ? `${text}\n\n${notes.join('；')}` : text;
  }
  async bindDevice(id, deviceId) {
    const task = this.tasks.find(t => t.id === id);
    if (!task || task.status === 'running' || task.status === 'cancelled') throw new Error('TASK_NOT_WAITING');
    task.approvalDeviceId = deviceId; await this.save(); return { ok: true };
  }
  async retryEnvironment(id) {
    const task = this.tasks.find(t => t.id === id);
    if (!task || task.status !== 'waiting_environment' || task.execution?.stopped) throw new Error('TASK_NOT_WAITING');
    delete task.execution.pending; task.status = 'pending'; await this.save(); return { ok: true };
  }
  async refreshApproval(id) {
    const task = this.tasks.find(t => t.id === id);
    if (!task || task.status !== 'waiting_approval' || task.execution?.stopped) throw new Error('TASK_NOT_WAITING');
    delete task.execution.pending; task.status = 'pending'; await this.save(); return { ok: true };
  }
  async resumeUnlocked() {
    for (const task of this.tasks.filter(t => t.status === 'waiting_environment' && t.execution?.pending?.reason === 'screen_locked' && !t.execution.stopped)) {
      delete task.execution.pending; task.status = 'pending';
    }
    await this.save(); return { ok: true };
  }
  list() { return this.tasks.map(({ id, kind, title, text, dueAt, repeatMinutes, status, result, attempts, runs, nextAttemptAt, lastError, delivery, history }) => ({ id, kind, title, text, dueAt, repeatMinutes, status, result, attempts, runs, nextAttemptAt, lastError, delivery, history:history?.slice(0, 3) })); }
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

  recordAttempt(task) {
    // Keep provider bodies, queries and credentials out of the shared history.
    const issues = [...new Set((task.toolErrors || []).map(({tool, message}) => {
      const codes = String(message).match(/(?:Exa|Bing|DuckDuckGo|DeepSeek|Anthropic)=(?:HTTP_\d{3}|CHALLENGE|NETWORK|TIMEOUT|NO_RESULT|RATE_LIMIT)|HTTP \d{3}/g);
      return [tool, ...(codes || [])].join(' ');
    }))].slice(0, 6);
    const entry = { at:new Date(this.now()).toISOString(), dueAt:task.dueAt, run:task.runs || 0,
      status:task.status === 'pending' ? task.lastRunStatus : task.status,
      delivery:task.deliveryStatus, error:task.lastError?.code,
      reason:task.lastError?.message, issues };
    task.history = [entry, ...(task.history || []).slice(0, 11)];
  }

  canTrigger(task) {
    if (!this.canRun(task) || task.kind === 'codex_notify' || task.outbound || task.manual) return false;
    if (task.status === 'pending') return !task.execution?.stopped && !unresolved(task.execution);
    return task.status === 'failed' && task.kind === 'action' && task.safeRetry === true &&
      !task.checkpoint?.sideEffectStarted && !task.execution?.stopped && !unresolved(task.execution) &&
      !Object.keys(task.execution?.records || {}).length && !Object.keys(task.execution?.actionScopes || {}).length;
  }

  async manualRun(id, runs, dueAt) {
    const task = this.tasks.find(t => t.id === id);
    if (!this.headless || !task || !this.canTrigger(task) || runs !== (task.runs || 0) || dueAt !== task.dueAt)
      return {ok:false};
    // A manual retry is still the same occurrence, even after automatic backoff ended.
    if (task.status === 'failed') task.status = 'pending';
    return this.trigger(id);
  }

  // Only an explicitly offline channel guarantees that no bytes were sent.
  // Keep the result and its original destination across restarts, never rerun the model.
  async dispatchResult(task) {
    const mail = task.outbound;
    let result;
    task.status = 'running';
    if (!mail.sending) {
      mail.sending = true;
      await this.save();
      try { result = await this.sendToChat({ ...mail.target, content:mail.text }); }
      catch { result = {ok:false}; }
    }
    if (result?.reason === 'CHANNEL_OFFLINE' && mail.retries < 3) {
      mail.sending = false;
      task.deliveryStatus = 'queued';
      task.status = 'pending';
      task.lastRunStatus = 'retrying';
      task.nextAttemptAt = new Date(this.now() + [30000,120000,600000][mail.retries++]).toISOString();
      task.result = mail.text;
      await this.save();
      return false;
    }
    task.deliveryStatus = result?.ok ? 'received' : 'failed';
    task.status = mail.status;
    task.result = result?.ok ? tr("{0}\n\n（已发到{1}）", [mail.text,channelLabel(mail.target.channelId)])
      : mail.text + '\n\n' + tr('没有确认送达');
    delete task.outbound;
    return true;
  }

  /// Bring a pending task forward to now and run it through the normal path.
  ///
  /// dueAt is untouched (the user set it); a now-marker runs it and repeats keep their schedule.
  async trigger(id) {
    const task = this.tasks.find(t => t.id === id);
    if (!task) return { ok: false, error: 'NOT_FOUND' };
    if (task.status === 'running') return { ok: false, error: 'ALREADY_RUNNING' };
    if (!['pending', 'scheduled'].includes(task.status)) return { ok: false, error: 'NOT_TRIGGERABLE', status: task.status };
    if (this.headless && !this.canTrigger(task)) return {ok:false,error:'NOT_TRIGGERABLE'};
    // Two clicks landing together: only one may say started. runDue's lock alone is not
    // enough — both calls would return ok and show two triggered notices.
    this._triggering ??= new Set();
    if (this._triggering.has(id)) return { ok: false, error: 'ALREADY_RUNNING' };
    this._triggering.add(id);
    try {
      if (this.headless) task.manual = true;
      task.nextAttemptAt = new Date(this.now()).toISOString();
      await this.save();
      await this.runDue({ directOnly: true });
      return { ok: true };
    } finally {
      this._triggering.delete(id);
    }
  }

  async runDue(options = {}) {
    const lane = options.directOnly ? 'directTick' : 'ticking';
    if (this[lane]) return;
    this[lane] = true;
    try { return await this.runDueOnce(options); } finally { this[lane] = false; }
  }
  async runDueOnce({ directOnly = false, actionOnly = false } = {}) {
    if (this.running && !directOnly) return;
    await this.reconcileDeliveries();
    const task = this.tasks.filter(t => t.status === 'pending' && this.canRun(t) && (!directOnly || t.kind !== 'action') && (!actionOnly || t.kind === 'action') && Date.parse(t.nextAttemptAt || t.dueAt) <= this.now()).sort((a,b) => Date.parse(a.dueAt)-Date.parse(b.dueAt))[0];
    if (!task) return;
    return withLocale(task.locale || currentLocale(), async () => {
    const isAction = task.kind === 'action';
    if (isAction && !task.outbound && !task.attempts && task.lastRunStatus === 'completed' && unresolved(task.execution)) {
      task.status = 'needs_verification';
      await this.save();
      return;
    }
    const resumingDelivery = this.headless && task.outbound;
    if (!resumingDelivery) {
      if (isAction || this.headless) delete task.deliveryStatus;
      if (this.headless) delete task.safeRetry;
      task.status = 'running'; task.attempts = (task.attempts || 0) + 1; task.runs = (task.runs || 0) + 1; delete task.nextAttemptAt;
      if (isAction) {
        // Migrate old repeating tasks whose completed journal survived into the next day.
        const prior = task.execution;
        if (task.repeatMinutes && task.attempts === 1 && prior && !unresolved(prior) &&
            (task.lastRunStatus === 'completed' || (task.lastRunStatus === 'failed' &&
             !task.checkpoint?.sideEffectStarted && !Object.keys(prior.records).length &&
             !Object.keys(prior.actionScopes || {}).length))) {
          delete task.execution;
          delete task.checkpoint;
        }
        delete task.queryUnverified;
        if (task.lastRunStatus) {
          delete task.toolErrors;
          delete task.lastError;
        }
        if (this.headless && !task.execution && !task.checkpoint) task.checkpoint = {sideEffectStarted:false};
      }
    } else {
      task.status = 'running';
      delete task.nextAttemptAt;
    }
    if (isAction) { this.running = true; this.onActivity?.(true); }
    const external = this.headless && ['weixin','wecom'].includes(task.target?.channelId);
    try {
      await this.save();
      if (!resumingDelivery) {
        try {
          if (task.kind === 'codex_notify') {
            const id = 'scheduled-' + createHash('sha256').update(`${task.id}:${task.dueAt}`).digest('hex').slice(0, 48);
            const receipt = await this.deliver(task, id);
            if (!receipt || !['queued', 'received'].includes(receipt.status) || receipt.id !== id) throw new Error('INVALID_DELIVERY_RECEIPT');
            task.delivery = { requestId: id, status: receipt.status };
            task.result = receipt.status === 'received' ? tr("Codex 已收到这条通知；收到不代表验收通过。") : tr("通知已进入持久队列，等待 Codex 接收；尚不代表已收到。");
          } else if (task.kind === 'reminder') task.result = external ? tr('到时间啦：{0}',[task.text]) : await this.deliverReminder(task);
          else {
            const produced = await this.execute(task);
            if (unresolved(task.execution)) throw suspension('needs_verification');
            const outcome = task.queryUnverified
              ? tr('「{0}」查询结果（未通过最终核验）\n{1}{2}', [task.title, produced, ''])
              : tr("「{0}」已完成：\n{1}{2}", [task.title, produced, '']);
            task.result = external ? outcome : await this.deliverOutcome(task, outcome);
          }
          delete task.lastError;
          task.status = 'completed';
        } catch (error) {
          const paused = taskSuspension(error);
          if (paused) {
            task.status = paused.taskSuspended.kind;
            task.lastRunStatus = task.status;
            // Waiting is durable and releases the engine; never manufacture completion.
            this.recordAttempt(task);
            await this.save(); return;
          }
          task.lastError = taskFailure(error);
          if (this.headless) task.safeRetry = error.retrySafe === true && !task.checkpoint?.sideEffectStarted &&
            !task.execution?.stopped && !task.execution?.pending &&
            !Object.keys(task.execution?.records || {}).length && !Object.keys(task.execution?.actionScopes || {}).length;
          const retryable = task.kind === 'codex_notify'
            ? !/ROUTE|INVALID_|CONFLICT|NOT_BOUND|ENOENT|EACCES|EPERM|ABORT|STOP|AUTH/.test(String(error.code || error.message))
            : this.headless ? task.safeRetry && ['CONNECTION','QUERY'].includes(task.lastError.code)
            : error.retrySafe === true && ['CONNECTION','QUERY'].includes(task.lastError.code);
          if (retryable && task.attempts < 4) {
            if (this.headless) delete task.manual;
            task.status = 'pending'; task.lastRunStatus = 'retrying';
            task.nextAttemptAt = new Date(this.now() + [30000, 120000, 600000][task.attempts - 1]).toISOString();
            task.result = tr("这次连接未完成，将在 {0} 重试（第{1}/4次）；不会重复已执行的任务动作。", [task.nextAttemptAt, task.attempts + 1]);
            this.recordAttempt(task);
            await this.save(); return;
          }
          task.status = 'failed';
          task.result = await this.failureResult(task);
        }
        if (external && task.status === 'completed') task.outbound = { status:task.status, text:task.result, target:{...task.target}, retries:0 };
      }
      if (isAction && task.outbound?.status === 'failed') {
        task.status = 'failed';
        task.result = task.outbound.text;
        delete task.outbound;
        delete task.deliveryStatus;
      }
      if (task.outbound && !await this.dispatchResult(task)) return;
      this.recordAttempt(task);
      delete task.manual;
      let event;
      if (!isAction || task.status !== 'failed') {
        event = this.event(task, task.result);
        // Record the outcome into conversation history before saving/notifying, so the notice
        // carries the message id and a restart does not lose the link between card and chat.
        let recorded = null;
        try { recorded = await this.recordEvent?.(task, event); } catch { recorded = null; }
        if (recorded?.sessionId && recorded?.messageId) {
          event.sessionId = recorded.sessionId; event.messageId = recorded.messageId;
        }
        this.events.push(event);
      }
      task.lastRunStatus = task.status;
      if (task.repeatMinutes && (unresolved(task.execution) || (task.status === 'failed' && task.checkpoint?.sideEffectStarted))) {
        task.status = 'needs_verification';
      } else if (task.repeatMinutes) {
        const step = task.repeatMinutes * 60000, previous = Date.parse(task.dueAt);
        task.dueAt = new Date(previous + Math.max(0, Math.floor((this.now() - previous) / step) + 1) * step).toISOString();
        // A new occurrence cannot share an MCP response, action journal or budget with the last one.
        if (isAction && task.status === 'completed') {
          delete task.execution;
          delete task.checkpoint;
        }
        task.status = 'pending'; task.attempts = 0; delete task.nextAttemptAt;
      }
      await this.save();
      if (event) this.notify?.(event);
    } finally { if (isAction) { this.running = false; this.onActivity?.(false); } }
    });
  }
  async reconcileDeliveries() {
    if (!this.deliveryStatus) return;
    let changed = false;
    for (const task of this.tasks.filter(t => t.delivery?.status === 'queued')) {
      try {
        if (await this.deliveryStatus(task) === 'received') {
          task.delivery.status = 'received'; task.result = tr("Codex 已收到这条通知；收到不代表验收通过。"); changed = true;
        }
      } catch { /* Keep queued evidence; never invent receipt or resend IPC. */ }
    }
    if (changed) await this.save();
  }
  tools(context = {}) {
    return [
      { name: 'current_time', label: '查询当前时间', description: '查询真实当前时间，创建定时任务或计算相对时间前先调用；返回 UTC 和用户时区的时间。',
        parameters: Type.Object({}), execute: async () => content({ now: new Date(this.now()).toISOString(), timeZone: this.timeZone || 'Asia/Shanghai', local: new Date(this.now()).toLocaleString('sv-SE', { timeZone: this.timeZone || 'Asia/Shanghai' }) }) },
      { name: 'schedule_task', label: '安排任务', description: '用户要求定时提醒或自动执行时保存任务。reminder 到点直接弹提醒；固定内容通知Codex必须用codex_notify：text直接保存通知正文，到点不调用模型，按创建时绑定路由持久投递并防重试重复；不要把Git核对等前置步骤写进通知。action用于需要模型执行的任务，沿用已授权目录、命令确认，连接故障仅在安全时重试。成功时交付结果，执行失败仅在任务记录中保留原因。app 运行时执行，重启后补执行过期的一次任务。重复周期按固定分钟计算。时间必须含时区。',
        usage: {
          "when": "用户要求未来提醒、执行任务或在固定时间发送已有Codex通知正文。",
          "workflow": [
            "先current_time获取真实时区时间，再计算明确dueAt。",
            "reminder直接提醒；action需要模型届时执行；codex_notify冻结已核实正文，需要宿主已有Codex绑定，不把Git检查等工作塞入通知正文。",
            "只有创建成功才说安排好了；后续用list_tasks取真实ID，cancel_task取消。Pupu退出或睡眠时不保证准时。"
          ]
        },
        parameters: Type.Object({ kind: Type.Union([Type.Literal('reminder'), Type.Literal('action'), Type.Literal('codex_notify')]), title: Type.String(), text: Type.String(), dueAt: Type.String(), repeatMinutes: Type.Optional(Type.Integer()), deliveryChannel: Type.Optional(Type.Union([Type.Literal('local'), Type.Literal('wecom'), Type.Literal('weixin'), Type.Literal('feishu')])) }),
        execute: async (_id, args) => content(await this.create(args, context)) },
      { name: 'list_tasks', label: '查看任务', description: '查看应用内保存的定时任务和状态。includeArchived 为 true 时额外返回归档总条数与最近的归档任务；归档是无损的，不淘汰历史。', parameters: Type.Object({ includeArchived: Type.Optional(Type.Boolean()), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }), execute: async (_id, args) => content(await this.listForAgent(args)) },
      { name: 'cancel_task', label: '取消任务', description: '取消用户指定的待执行任务。先查询真实任务 ID，不要猜测。', parameters: Type.Object({ id: Type.String() }), execute: async (_id, { id }) => content(await this.cancel(id)) },
    ];
  }
}

/// User-facing channel name: fixed channelId map, not the localised label.
export function channelLabel(channelId) {
  if (channelId === 'weixin') return tr('微信');
  if (channelId === 'wecom') return tr('企业微信');
  if (channelId === 'feishu') return tr('飞书');
  return tr('本机');
}

/// Turn a push failure reason into a sentence; unknown reasons stay codes.
export function failureText(reason) {
  switch (reason) {
    case 'CHANNEL_OFFLINE': return tr('渠道当前没连上');
    case 'NO_BINDING': return tr('找不到这个会话的绑定');
    case 'NO_USER_ID': return tr('不知道这条私聊的用户');
    case 'NO_CHAT_ID': return tr('不知道这个群聊的 id');
    default: return tr('发送失败');
  }
}

// Store a stable, non-secret diagnostic rather than provider bodies or API credentials.
export function taskFailure(error) {
  const value = String(error?.code || error?.message || '');
  if (/TASK_QUERY_FAILED|SEARCH_UNAVAILABLE|网页返回 HTTP/i.test(value)) return { code: 'QUERY', message: '查询失败，未能从数据源获取可用结果' };
  if (/TASK_INCOMPLETE/.test(value)) return { code: 'EXECUTION', message: '任务未通过完成检查，请查看任务会话' };
  if (/401|403|AUTH|API.?KEY|MODEL_NOT_CONFIGURED/i.test(value)) return { code: 'AUTH', message: '模型未配置或认证失败，请检查模型设置' };
  if (/ROUTE|NOT_BOUND|REQUEST_ID_CONFLICT/.test(value)) return { code: 'ROUTE', message: '通知绑定已变化或回执冲突，请检查协作绑定' };
  if (/ABORT|STOP|取消|停止|denied/i.test(value)) return { code: 'STOPPED', message: '已停止或未获授权' };
  if (/CONNECTION|ECONN|ETIMEDOUT|EAI_AGAIN|network|fetch failed|timeout|429|50[234]/i.test(value)) return { code: 'CONNECTION', message: '网络或模型服务连接失败' };
  if (/TASK_TOOL_FAILED|权限|授权|EACCES|EPERM/.test(value)) return { code: 'TOOL', message: '工具执行失败或权限不足，请查看任务会话' };
  return { code: 'EXECUTION', message: '执行未完成，请查看任务会话与工具结果' };
}
