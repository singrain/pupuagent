import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJson, writeJson } from '../store.mjs';

/// Background Agent jobs delegated from Live.
///
/// Runs on the same Pi engine as chat but in a separate session file, one job
/// at a time. Live keeps talking while it runs; completion returns a summary
/// that Live can announce by voice.
export class BackgroundJobs {
  constructor(root, { engine, getModel, emit = () => {}, onFinish = () => {}, now = () => Date.now() } = {}) {
    this.path = join(root, 'background-jobs.json');
    this.engine = engine;
    this.getModel = getModel;
    this.emit = emit;
    this.onFinish = onFinish;
    this.now = now;
    this.jobs = [];
    this.currentJobId = null;
    this._disposed = false;
  }

  async init() {
    let saved = [];
    try { saved = await readJson(this.path, []); } catch { saved = []; }
    this.jobs = Array.isArray(saved) ? saved.filter(job => job && typeof job === 'object' && job.id) : [];
    let changed = false;
    for (const job of this.jobs) {
      if (job.status === 'running' || job.status === 'queued') {
        job.status = 'failed';
        job.error = 'pupu 退出时任务还没跑完';
        job.endedAt = this.now();
        changed = true;
      }
    }
    if (changed) await this._save();
  }

  get busy() {
    return Boolean(this.currentJobId) || this.jobs.some(job => job.status === 'queued');
  }

  _find(id) {
    const key = String(id || '').trim();
    return this.jobs.find(job => job.id === key) || null;
  }

  summarize(job) {
    if (!job) return null;
    return {
      id: job.id,
      task: job.task,
      expect: job.expect || '',
      status: job.status,
      createdAt: job.createdAt || 0,
      startedAt: job.startedAt || 0,
      endedAt: job.endedAt || 0,
      summary: job.summary || '',
      error: job.error || '',
      requirements: Array.isArray(job.requirements) ? job.requirements.slice(-8) : [],
    };
  }

  list(limit = 20) {
    return this.jobs.slice(0, limit).map(job => this.summarize(job));
  }

  async _save() {
    try { await writeJson(this.path, this.jobs.slice(0, 50)); } catch { /* persistence is best effort */ }
  }

  _emit(action, job, extra = {}) {
    try { this.emit({ action, job: this.summarize(job), ...extra }); } catch { /* UI best effort */ }
  }

  async delegate(task, { expect = '', source = 'voice' } = {}) {
    const text = String(task ?? '').trim();
    if (!text) throw new Error('BACKGROUND_TASK_REQUIRED');
    const job = {
      id: `bg-${this.now().toString(36)}-${randomUUID().slice(0, 6)}`,
      task: text.slice(0, 2000),
      expect: String(expect || '').trim().slice(0, 500),
      requirements: [],
      status: 'queued',
      createdAt: this.now(),
      source: source === 'text' ? 'text' : 'voice',
    };
    this.jobs.unshift(job);
    if (this.jobs.length > 50) this.jobs.length = 50;
    await this._save();
    this._emit('delegated', job);
    this._pump();
    return this.summarize(job);
  }

  _pump() {
    if (this._disposed || this.currentJobId) return;
    const next = [...this.jobs].reverse().find(job => job.status === 'queued');
    if (!next) return;
    this.currentJobId = next.id;
    void this._run(next);
  }

  async _run(job) {
    job.status = 'running';
    job.startedAt = this.now();
    job.busyRetries = job.busyRetries || 0;
    await this._save();
    this._emit('started', job);
    let retry = false;
    try {
      const model = this.getModel?.();
      if (!model?.config || !model?.key) throw new Error('MODEL_NOT_CONFIGURED');
      const lines = [job.task];
      if (job.expect) lines.push(`把结果整理成：${job.expect}`);
      if (job.requirements.length) {
        lines.push(`用户追加的要求：\n${job.requirements.map((item, index) => `${index + 1}. ${item}`).join('\n')}`);
      }
      const result = await this.engine.run(model.config, model.key, lines.join('\n\n'), () => {}, false, {
        background: true,
        backgroundTaskId: job.id,
      });
      if (job.cancelRequested) {
        job.status = 'cancelled';
        job.endedAt = this.now();
      } else {
        job.status = 'completed';
        job.summary = String(result ?? '').trim().slice(0, 4000);
        job.endedAt = this.now();
      }
    } catch (error) {
      const raw = String(error?.message || error || '');
      if (job.cancelRequested || /REQUEST_ABORTED|INTERRUPTED|aborted/i.test(raw)) {
        job.status = 'cancelled';
        job.endedAt = this.now();
      } else if (raw === 'ENGINE_BUSY' && job.busyRetries < 20) {
        job.busyRetries += 1;
        job.status = 'queued';
        job.startedAt = 0;
        retry = true;
        this.currentJobId = null;
        await this._save();
        this._emit('queued', job);
        const timer = setTimeout(() => this._pump(), 3000);
        timer.unref?.();
      } else {
        job.status = 'failed';
        job.error = raw.slice(0, 500) || '后台任务失败';
        job.endedAt = this.now();
      }
    } finally {
      if (this.currentJobId === job.id) this.currentJobId = null;
    }
    if (retry) return;
    await this._save();
    this._emit(job.status, job);
    if (job.status === 'completed' || job.status === 'failed') {
      try { this.onFinish(job); } catch { /* announcement best effort */ }
    }
    this._pump();
  }

  async append(id, requirement) {
    const job = this._find(id);
    if (!job) return { ok: false, reason: 'NOT_FOUND' };
    const text = String(requirement ?? '').trim().slice(0, 1000);
    if (!text) return { ok: false, reason: 'EMPTY' };
    if (!['queued', 'running'].includes(job.status)) return { ok: false, reason: 'FINISHED' };
    if (job.status === 'running') {
      if (this.currentJobId !== job.id || typeof this.engine.steer !== 'function') return { ok: false, reason: 'NOT_ACTIVE' };
      const outcome = this.engine.steer(text);
      if (!outcome?.accepted) return { ok: false, reason: outcome?.reason || 'NOT_ACTIVE' };
    }
    job.requirements.push(text);
    await this._save();
    this._emit('appended', job);
    return { ok: true, job: this.summarize(job) };
  }

  async cancel(id) {
    const job = this._find(id);
    if (!job) return { ok: false, reason: 'NOT_FOUND' };
    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.endedAt = this.now();
      await this._save();
      this._emit('cancelled', job);
      return { ok: true, job: this.summarize(job) };
    }
    if (job.status === 'running') {
      job.cancelRequested = true;
      if (this.currentJobId === job.id && typeof this.engine.abortBackground === 'function') {
        try { await this.engine.abortBackground(); } catch { /* run catch settles it */ }
      } else if (this.currentJobId === job.id && typeof this.engine.abort === 'function') {
        try { await this.engine.abort(); } catch { /* run catch settles it */ }
      }
      return { ok: true, job: this.summarize(job), cancelling: true };
    }
    return { ok: false, reason: 'FINISHED' };
  }

  dispose() {
    this._disposed = true;
    this.currentJobId = null;
  }
}

export function statusLabel(status) {
  switch (status) {
    case 'queued': return '排队中';
    case 'running': return '正在做';
    case 'completed': return '已完成';
    case 'failed': return '没做成';
    case 'cancelled': return '已取消';
    default: return status || '未知';
  }
}
