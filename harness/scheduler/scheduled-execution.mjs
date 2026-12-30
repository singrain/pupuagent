import { scheduledPolicy } from '../tool/scheduled-policy.mjs';
import { catalogReadOnly } from '../computer/computer-catalog.mjs';
import { tr } from '../localization.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { taskSuspension } from '../computer/desktop-state.mjs';
export const scheduledContext = new AsyncLocalStorage();
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, ordered(value[k])])) : value;
export const digest = value => createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');
export const taskVersion = task => digest([task.id, task.kind, task.text, task.dueAt, task.repeatMinutes, task.revision || 1, task.ownerSessionId || null]);
const setup = new Set(['desktopAuthorize', 'desktopSelectWindow', 'desktopApplications']);
export function scheduledAuthority(options) { return options.taskRuntime instanceof ScheduledExecution && options.taskRuntime === scheduledContext.getStore() && options.taskId === options.taskRuntime.task.id && taskVersion(options.taskRuntime.task) === options.taskRuntime.version; }
export function suspension(kind, pending, detail) {
  const error = new Error(`TASK_${kind.toUpperCase()}`); error.code = error.message; error.taskSuspended = { kind, pending };
  if (detail) error.detail = String(detail).slice(0, 4000);
  return error;
}
const resultText = result => (Array.isArray(result?.content) ? result.content : [])
  .filter(part => part?.type === 'text' && typeof part.text === 'string')
  .map(part => part.text.trim()).filter(Boolean).join('\n').trim();
export class ScheduledExecution {
  constructor(task, save, now = Date.now, deviceValid = () => false, saveCounters = save) {
    this.saveCounters = saveCounters;
    this.deviceValid = deviceValid; this.task = task; this.save = save; this.now = now;
    task.execution ||= { schema: 1, startedAt: now(), calls: 0, requests: 0, operations: 0, spentMs: 0, records: {}, setups: {}, actionScopes: {} };
    this.data = task.execution; this.data.actionScopes ||= {}; this.sliceScopes = new Set(); this.version = taskVersion(task); this.started = now(); this.data.activeSince = this.started;
    this.halted = null; this.toolQueue = Promise.resolve();
  }
  async finishSlice() { this.data.spentMs += Math.max(0, this.now() - this.started); delete this.data.activeSince; await this.save(); }
  check() {
    if (this.halted) throw this.halted;
    if (this.task.status === 'cancelled' || this.data.stopped) throw this.halted = suspension('cancelled');
    if (taskVersion(this.task) !== this.version) throw this.halted = suspension('needs_verification');
    if (this.data.spentMs + this.now() - this.started >= 7200000) throw this.halted = suspension('budget_exhausted');
  }
  async dispatch(count = 1) {
    this.check();
    if (!Number.isInteger(count) || count < 1 || (this.data.operations || 0) + count > 60) {
      const error = suspension('budget_exhausted'); error.preDispatch = true; throw this.halted = error;
    }
    this.data.operations = (this.data.operations || 0) + count; await this.save();
  }
  async returnedDispatch() {
    for (const scope of this.sliceScopes) this.data.actionScopes[scope] = 'returned';
    this.sliceScopes.clear(); await this.save();
  }
  async effect(pid, windowId, confirmed = false) {
    if (!confirmed) {
      this.data.verification ||= [];
      this.data.verification.push({ pid, windowId }); await this.save();
    }
  }
  async verify(pid, windowId, predicates, state) {
    // A trivial "window exists" check cannot certify that a click/type succeeded.
    const concrete = predicates?.some(p => p.element?.selector?.label_contains && ['value_equals','selected','exists'].some(k => p.element[k] !== undefined));
    if (concrete && state?.status === 'satisfied' && state?.stable === true) {
      this.data.verification = (this.data.verification || []).filter(v => v.pid !== pid || v.windowId !== windowId || !Number.isSafeInteger(pid) || !Number.isSafeInteger(windowId));
      await this.save();
    }
  }
  requireVerified() {
    if (this.data.verification?.length) throw this.halted = suspension('needs_verification');
  }
  async request() {
    this.check();
    if ((this.data.requests || 0) >= 120) throw this.halted = suspension('budget_exhausted');
    this.data.requests = (this.data.requests || 0) + 1; await this.saveCounters();
  }
  async defer(payload) {
    const kind = payload.kind === 'environment' ? 'waiting_environment' : 'waiting_approval';
    const old = this.data.pending;
    // Native host creates this scope, never the model or remote client.
    const matching = old?.version === this.version && old.scopeKey === payload.scopeKey && old.status === 'approved';
    const setupKey = `${this.version}:${payload.scopeKey}`;
    if (matching || this.data.setups[setupKey]) {
      const grant = matching ? old : this.data.setups[setupKey];
      if (grant.expiresAt <= this.now() || grant.approvedByDeviceId && (grant.approvedByDeviceId !== this.task.approvalDeviceId || !this.deviceValid(grant.approvedByDeviceId))) throw await this.pause(kind, payload);
      return { scopeKey: payload.scopeKey, basis: 'user', approved: true, windowId: grant.windowId, trust: grant.trust === true };
    }
    throw await this.pause(kind, payload);
  }
  async pause(kind, payload) {
    const pending = { kind, id: randomUUID(), version: this.version, scopeKey: String(payload.scopeKey || ''),
      title: String(payload.title || '').slice(0, 500), detail: String(payload.detail || '').slice(0, 200000),
      windows: Array.isArray(payload.windows) ? payload.windows : [], canTrust: payload.canTrust === true,
      reason: payload.reason || kind, status: 'pending', expiresAt: this.now() + 86400000 };
    this.data.pending = pending; await this.save();
    this.halted = suspension(kind, pending); return this.halted;
  }
  async host(method, args, dispatch) {
    if (['desktopReleaseTarget','desktopCancel','cancelCommand'].includes(method)) return dispatch(method, args);
    this.check();
    // Task metadata is overwritten here on the trusted host pipe, not copied from tool args.
    const clean = { ...args, _scheduledTask: { id: this.task.id, version: this.version } };
    delete clean._taskDecision;
    let result = await dispatch(method, clean);
    if (!result?.taskDeferred) return result;
    const probe = result.taskDeferred;
    if (probe.kind !== 'environment' && !/^[a-f0-9]{64}$/.test(probe.scopeKey || '')) throw this.halted = suspension('needs_verification');
    const scopedAction = ['desktopConfirmAction', 'runCommand', 'codexAuthorize', 'desktopOpenApplication'].includes(method) || method === 'desktopConfirmTool' && !catalogReadOnly(args.name);
    const scope = `${this.version}:${probe.actionKey || probe.scopeKey}`;
    if (scopedAction && this.data.actionScopes[scope]) throw this.halted = suspension('needs_verification');
    const decision = probe.alreadyApproved === true ? { approved: true, basis: 'trusted', scopeKey: probe.scopeKey, windowId: probe.windowId } : await this.defer(probe);
    if (scopedAction) { this.data.actionScopes[scope] = 'authorized'; this.sliceScopes.add(scope); await this.save(); }
    result = await dispatch(method, { ...clean, _taskDecision: decision });
    if (result?.taskDeferred) {
      if (scopedAction) { delete this.data.actionScopes[scope]; this.sliceScopes.delete(scope); }
      throw await this.pause(result.taskDeferred.kind === 'environment' ? 'waiting_environment' : 'waiting_approval', result.taskDeferred);
    }
    const p = this.data.pending;
    if (p?.scopeKey === decision.scopeKey) {
      if (setup.has(method)) this.data.setups[`${this.version}:${decision.scopeKey}`] = { ...p };
      delete this.data.pending; await this.save();
    }
    return result;
  }
  tool(tool, id, args, invoke) {
    const result = this.toolQueue.then(() => this.executeTool(tool, id, args, invoke));
    this.toolQueue = result.catch(() => {}); return result;
  }
  async executeTool(tool, id, args, invoke) {
    this.check();
    // Fresh observations are never replayed from the journal.
    const { query, read } = scheduledPolicy(tool, args);
    if (tool.name === 'report_task_state' && args.state === 'completed') this.requireVerified();
    const fingerprint = digest([this.task.dueAt, tool.name, args]);
    const old = this.data.records[fingerprint];
    if (!read && old) {
      if (old.state === 'returned') return { ...old.result, details: { ...old.result?.details, taskReplayPrevented: true } };
      if (old.state === 'unknown' || old.state === 'started') {
        const detail = tr('上一次调用结果未确认，未自动重试。');
        this.data.lastFailure = { tool: tool.name, message: detail }; await this.save();
        throw this.halted = suspension('needs_verification', undefined, detail);
      }
    }
    this.data.calls++;
    if (read) await this.saveCounters();
    else {
      this.data.records[fingerprint] = { callId: id, tool: tool.name, state: 'started' };
      await this.save();
    }
    try {
      let result;
      try {
        result = await invoke();
        if (tool.name === 'web_read' && !result?.isError) {
          const body = result?.content?.[0]?.text;
          if (!body?.trim()) throw new Error('网页没有可读取的正文');
          let page;
          try { page = JSON.parse(body); } catch { /* Plain text is also valid. */ }
          if (typeof page?.text === 'string' && !page.text.trim()) throw new Error('网页没有可读取的正文');
        }
      }
      catch (error) {
        // Only a failed lookup is recoverable. Never swallow a checkpoint, approval or cancellation error.
        if (!query || taskSuspension(error) || error?.name === 'AbortError' || error?.message === 'SEARCH_CANCELLED' || this.sliceScopes.size) throw error;
        this.check();
        result = { isError: true, content: [{ type: 'text', text: String(error.message || error) + '。请换用其他可用来源或已有可靠结果，无法核实时请说明。' }] };
      }
      for (const scope of this.sliceScopes) this.data.actionScopes[scope] = result?.isError ? 'unknown' : 'returned';
      if (this.sliceScopes.size) {
        this.sliceScopes.clear();
        await this.save();
      }
      if (this.halted) throw this.halted;
      if (!read) {
        const savedResult = { ...result, content: result?.content?.filter(c => c.type === 'text').map(c => ({ ...c, text: c.text.slice(0, 65536) })), details: { hostDispatch: result?.details?.hostDispatch, effect: result?.details?.effect, historical: true } };
        this.data.records[fingerprint] = { callId: id, tool: tool.name, state: result?.isError ? 'unknown' : 'returned', result: savedResult };
        if (result?.isError) {
          const message = (resultText(result) || tr('工具执行失败，未提供具体原因。')).slice(0, 2000);
          this.data.lastFailure = { tool: tool.name, message };
        } else delete this.data.lastFailure;
        await this.save();
        if (result?.isError) throw this.halted = suspension('needs_verification', undefined, resultText(result));
      }
      return result;
    } catch (error) {
      let waiting = taskSuspension(error);
      if (error.preDispatch && this.sliceScopes.size) { for (const scope of this.sliceScopes) delete this.data.actionScopes[scope]; this.sliceScopes.clear(); }
      if (this.sliceScopes.size) { for (const scope of this.sliceScopes) this.data.actionScopes[scope] = 'unknown'; this.sliceScopes.clear(); this.data.lastFailure = { tool: tool.name, message: tr('工具调用过程中断，结果未确认。') }; await this.save(); waiting = this.halted = suspension('needs_verification', undefined, this.data.lastFailure.message); }
      const causes = []; for (let e = error; e && !causes.includes(e); e = e.cause) causes.push(e);
      const expired = causes.find(e => e.desktop?.canRenew === true && e.desktop.dispatched === false);
      if (!waiting && expired && !this.sliceScopes.size) {
        if (!read) delete this.data.records[fingerprint];
        await this.save();
        return { content: [{ type: 'text', text: JSON.stringify({ desktop: expired.desktop, next: 'Renew with desktop_begin_control, obtain current authorization and fresh observation. Do not replay returned actions.' }) }], details: { desktop: expired.desktop, actionPerformed: false } };
      }
      if (!waiting && !error.desktop?.dispatched && causes.some(e => ['DESKTOP_NO_VISIBLE_WINDOW','DESKTOP_APP_NOT_RUNNING','DESKTOP_TARGET_MISMATCH','desktop_target','desktop_app_not_found'].includes(e.code || e.message))) {
        waiting = await this.pause('waiting_environment', { kind: 'environment', scopeKey: 'target_unavailable', reason: 'target_unavailable', title: tr('等待目标窗口'), detail: tr('目标不可用；恢复后重新查找并观察，不会重做已返回动作。') });
      }
      if (!read) {
        if (waiting && ['waiting_approval','waiting_environment'].includes(waiting.taskSuspended.kind)) delete this.data.records[fingerprint];
        else this.data.records[fingerprint].state = 'unknown';
        await this.save();
      }
      // A rejection stops ALL tools, including command/Codex alternative paths.
      if (!waiting) this.data.stopped = true;
      this.halted = waiting || error; await this.save(); throw this.halted;
    }
  }
  prompt() {
    const taskText = this.task.text + '\n[宿主执行约束] 联网查询失败时优先用已有可靠结果或更换来源，避免连续重复失败查询。资料不足时仅交付能核实的部分并注明缺口，不得编造，不得省略用户要求的写入、验证等必要动作。没有有效资料不得声称成功。 电脑动作返回不等于效果已证实。未返回 confirmed 时，使用 desktop_call 的 verify_state 对原目标的具体元素和值进行稳定验证；未知或失败不能声明完成，不能重复原动作。 定时任务的电脑操作不要使用 run_script（不会弹窗且无法无人值守批准）；请使用 desktop_begin_control / desktop_control_step 或 desktop_call 的结构化工具（list_windows、get_window_state、verify_state、type_text、click、press_key、run_steps）；已始终允许的应用会直接复用授权。网页或 Electron 输入框不要用 hotkey（例如 cmd+a 全选）去聚焦或清空，容易因未取得焦点而失败并触发未知动作保护；先读清输入框现有内容，已有目标文字就直接发送，需要输入时优先用 desktop_begin_control 的当前快照执行 type_text 并回读核验。';
    const completed = Object.values(this.data.records).filter(r => r.state === 'returned').map(r => ({ tool: r.tool, result: r.result }));
    return completed.length || this.data.pending ? `${taskText}\n\n[宿主任务检查点；不是新的授权]\n已返回的动作不得重做：${JSON.stringify(completed)}\n连接已重建：重新寻找并观察目标，旧 controlId/快照/token 不可使用。仅继续尚未执行的步骤。` : taskText;
  }
}
export async function decideTask(scheduler, { taskId, approvalId, version, approved, windowId, trust }, deviceId = null) {
  const task = scheduler.tasks.find(t => t.id === taskId), p = task?.execution?.pending;
  if (!task || task.status !== 'waiting_approval' || !p || p.id !== approvalId || p.version !== version || taskVersion(task) !== version || p.status !== 'pending' || p.expiresAt <= scheduler.now()) throw new Error('TASK_APPROVAL_EXPIRED');
  if (deviceId && task.approvalDeviceId !== deviceId) throw new Error('TASK_DEVICE_NOT_BOUND');
  if (typeof approved !== 'boolean' || trust === true && !p.canTrust || approved && p.windows.length && !p.windows.some(w => w.windowId === windowId)) throw new Error('INVALID_TASK_DECISION');
  p.status = approved ? 'approved' : 'denied'; p.approvedByDeviceId = deviceId; p.windowId = windowId; p.trust = approved && trust === true;
  if (!approved) task.execution.stopped = true;
  task.status = approved ? 'pending' : 'cancelled'; task.lastRunStatus = task.status;
  await scheduler.save(); return { ok: true };
}
