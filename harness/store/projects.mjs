import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { jsonToolResult } from '../tool-result.mjs';

/**
 * Ledger and routing for delegated project runs.
 *
 * Routing is deterministic: a project is found by id, never guessed by name. No match
 * or two matches is refused with candidates — picked the closest is invisible to the user.
 *
 * A worker is a separate engine instance inside the same backend process, not a child:
 * the model key lives only in memory (host-injected), a child could not authenticate.
 * Released after use, sharing no state with the main session; concurrency 3 = three instances.
 */

export const MAX_WORKERS = 3;
const RUN_DIR = 'project-runs';
const TERMINAL = new Set(['done', 'failed', 'cancelled']);

function fail(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();

/** Public shape of a record: a running one carries how long quiet — the line between running and stuck. */
function withIdle(run) {
  if (!run || run.status !== 'running') return run;
  const last = Date.parse(run.updatedAt || run.startedAt) || Date.now();
  return { ...run, idleSeconds: Math.max(0, Math.round((Date.now() - last) / 1000)) };
}

/**
 * Resolve an input to exactly one project session: id-like input matches by id,
 * otherwise by title — several hits is ambiguous and never chosen for the user.
 */
export function resolveProject(items, input) {
  const wanted = clean(input);
  if (!wanted) throw fail('PROJECT_REQUIRED', '没有说要派给哪个项目。');
  const projects = items.filter(item => item.kind === 'project');
  const byId = projects.find(item => item.id === wanted);
  if (byId) return byId;
  const byTitle = projects.filter(item => clean(item.title) === wanted);
  if (byTitle.length === 1) return byTitle[0];
  if (byTitle.length > 1) {
    throw fail('PROJECT_AMBIGUOUS', `有两个项目都叫「${wanted}」，请用 id 指定。`);
  }
  const known = projects.map(item => `${item.title}（${item.id}）`).join('、');
  throw fail('PROJECT_NOT_FOUND', known ? `没有这个项目。现有：${known}` : '还没有任何项目。');
}

export class ProjectRuns {
  /**
   * @param {string} root app data root
   * @param {{history: {inventory: () => Promise<{items: object[]}>, target: (id: string) => Promise<object>},
   *          runWorker: (run: object) => Promise<void>}} options
   */
  constructor(root, { history, runWorker, onFinish = null }) {
    this.root = root;
    this.history = history;
    this.runWorker = runWorker;
    // Callback after finishing: lets the main session speak up — not wait to be asked.
    // Work delivered silently looks like not done.
    this.onFinish = onFinish;
    this.dir = join(root, RUN_DIR);
    // runIds actually running in this process; gone when the process is — hence no fake still-running after restart.
    this.active = new Set();
    // Heartbeat write throttle: runId -> last write time.
    this.touched = new Map();
  }

  async _read(runId) {
    if (!/^[\w-]+$/.test(String(runId ?? ''))) throw fail('RUN_NOT_FOUND', '这次派活不存在。');
    try {
      return JSON.parse(await readFile(join(this.dir, `${runId}.json`), 'utf8'));
    } catch {
      throw fail('RUN_NOT_FOUND', '这次派活不存在。');
    }
  }

  async _write(run) {
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, `${run.runId}.json`), `${JSON.stringify(run, null, 2)}\n`);
    return run;
  }

  /** All records, newest first. A missing directory means nothing was delegated. */
  async list() {
    let names = [];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const runs = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        runs.push(JSON.parse(await readFile(join(this.dir, name), 'utf8')));
      } catch {
        // A half-written file is not a run: an unreadable record must not become a fake running one.
      }
    }
    return runs.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  }

  /** Live runs. running without an in-process entry is a leftover from a previous process. */
  async live() {
    const runs = await this.list();
    return runs.filter(run => !TERMINAL.has(run.status) && this.active.has(run.runId));
  }

  /**
   * Delegate: returns runId at once; the worker runs in the background.
   */
  async start({ project, task }) {
    const wanted = clean(task);
    if (!wanted) throw fail('TASK_EMPTY', '没有说要它做什么。');
    if (wanted.length > 4000) throw fail('TASK_TOO_LARGE', '这次交代太长了，请拆成一件事一件地说。');

    const { items } = await this.history.inventory();
    const target = resolveProject(items, project);

    const live = await this.live();
    // One session cannot have two mouths: two workers writing one file scramble the history.
    const busy = live.find(run => run.projectId === target.id);
    if (busy) {
      throw fail('DELEGATION_BUSY', `「${target.title}」手上还有一件没做完（${busy.runId}）。`);
    }
    if (live.length >= MAX_WORKERS) {
      throw fail('DELEGATION_LIMIT', `同时在做的已经有 ${live.length} 件，等一件做完再派。`);
    }

    const run = {
      runId: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      projectId: target.id,
      projectTitle: target.title,
      workspace: target.project?.root || '',
      task: wanted,
      status: 'running',
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      endedAt: null,
      summary: null,
      error: null,
    };
    await this._write(run);
    this.active.add(run.runId);
    // Dispatch counts as a heartbeat; don't rewrite the same time in the first seconds.
    this.touched.set(run.runId, Date.now());

    // Not awaited: delegation is async; the main chat goes on. finish writes the ledger.
    Promise.resolve()
      .then(() => this.runWorker({ ...run }))
      .catch(async error => {
        await this.finish(run.runId, { status: 'failed', error: clean(error?.message || error) }).catch(() => {});
      })
      .finally(() => this.active.delete(run.runId));

    return run;
  }

  /**
   * Check once: running with no in-process entry is a leftover from the last process —
   * mark failed, or a ghost record would hold the project forever.
   */
  async status(runId) {
    const run = await this._read(runId);
    if (TERMINAL.has(run.status) || this.active.has(run.runId)) return withIdle(run);
    return this._write({ ...run, status: 'failed', endedAt: new Date().toISOString(), error: 'INTERRUPTED' });
  }

  /** Finish: called by the worker. Only running -> terminal; a repeat never overwrites a result. */
  async finish(runId, { status, summary, error }) {
    const run = await this._read(runId);
    if (TERMINAL.has(run.status)) return run;
    if (!['done', 'failed'].includes(status)) throw fail('RUN_STATUS_INVALID', '收尾状态不对。');
    this.active.delete(run.runId);
    const done = await this._write({
      ...run,
      status,
      summary: status === 'done' ? String(summary ?? '').trim().slice(0, 1200) : null,
      error: status === 'done' ? null : clean(error || 'UNKNOWN'),
      endedAt: new Date().toISOString(),
      // Finished is not reported: keep the flag so the main session can raise it next time.
      // Otherwise good work waits for the user to ask and looks unfinished.
      notified: false,
    });
    if (this.onFinish) Promise.resolve().then(() => this.onFinish(done)).catch(() => {});
    return done;
  }

  /// Runs finished but not yet reported to the main session.
  async unreported() {
    let files = [];
    try {
      files = await readdir(this.dir);
    } catch {
      return [];
    }
    const runs = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const run = JSON.parse(await readFile(join(this.dir, file), 'utf8'));
        if (TERMINAL.has(run.status) && run.status !== 'running' && !run.notified) runs.push(run);
      } catch {
        // One unreadable record does not affect the rest
      }
    }
    return runs.sort((a, b) => String(a.endedAt || '').localeCompare(String(b.endedAt || '')));
  }

  /** A note for the main session at the start of a turn; empty when there is nothing to say. */
  async notes(limit = 3) {
    const pending = (await this.unreported()).slice(-limit);
    if (!pending.length) return { text: '', ids: [] };
    const lines = pending.map(run => {
      const body = run.status === 'done'
        ? clean(run.summary || '').slice(0, 260)
        : `失败了：${clean(run.error || 'UNKNOWN')}`;
      return `- ${run.projectTitle}（${run.runId}）${run.status === 'done' ? '已做完' : '没做成'}：${body}`;
    });
    const text = [
      '## 我分头做的那部分做完了',
      '这是我自己另一头干活的结果，不是别人交来的报告。这一轮用第一句话告诉用户哪件完了，用「我」说（“我修完了”），不要说“它回报”“那个项目说”；要细节就用 project_report 取完整回执。',
      ...lines,
    ].join('\n');
    return { text, ids: pending.map(run => run.runId) };
  }

  /// Reported once is enough; otherwise it nags every turn.
  async reported(ids) {
    for (const id of ids) {
      const run = await this._read(id).catch(() => null);
      if (!run) continue;
      await this._write({ ...run, notified: true }).catch(() => {});
    }
  }

  /**
   * Touch: the worker is alive and working. Without it, running 5 min and stuck 5 min
   *
   * look the same — and that look gets healthy runs killed. Disk writes throttled to 5s:
   * one turn has dozens of deltas.
   */
  async touch(runId) {
    const now = Date.now();
    if (now - (this.touched.get(runId) || 0) < 5000) return null;
    this.touched.set(runId, now);
    const run = await this._read(runId).catch(() => null);
    if (!run || TERMINAL.has(run.status)) return run;
    return this._write({ ...run, updatedAt: new Date(now).toISOString() });
  }

  /** Roster for the main session: projects only, not every session. */
  async roster() {
    const { items } = await this.history.inventory();
    return items
      .filter(item => item.kind === 'project')
      .map(item => ({ id: item.id, title: clean(item.title), brief: clean(item.project?.brief), root: item.project?.root || '' }));
  }

  /** Whether a background run is writing this session; one file cannot have two writers. */
  async busyFor(sessionId) {
    if (!sessionId) return null;
    const live = await this.live();
    return live.find(run => run.projectId === sessionId) || null;
  }

  /**
   * Delegation gate before a turn: (1) target session has a background run -> block,
   * so front and worker don't write one .jsonl; (2) only the Mac main session dispatches
   * and receives receipts — project or child sessions get neither.
   */
  async prepareTurn({ sessionId = null, defaultId = null, remoteSession = false } = {}) {
    const busy = sessionId ? await this.busyFor(sessionId) : null;
    if (busy) {
      throw fail('PROJECT_BUSY', `「${busy.projectTitle}」正在后台处理上一件派活（${busy.runId}），等做完再聊。`);
    }
    const isMain = !sessionId || !defaultId || sessionId === defaultId;
    if (!isMain) return { isMain: false, projectTools: [], delegationNotes: '', reportedIds: [] };
    const notes = await this.notes();
    return {
      isMain: true,
      projectTools: projectTools(this),
      delegationNotes: notes.text,
      reportedIds: notes.ids,
    };
  }
}

/**
 * Proactive reporter after a run finishes: (1) joins the main queue — if the main
 *
 * session is busy, report right after that turn; (2) re-check the ledger and skip if
 * already reported; (3) explicitly bound to the main session (defaultId).
 */
export function createAnnouncer({ store, companion, engine, history, runs, enqueue = fn => Promise.resolve().then(fn), contextOpen = '[PUPU-CONTEXT]', contextClose = '[/PUPU-CONTEXT]' }) {
  const deferred = [];
  const runOne = async run => {
    if (!run || !store.config || !companion.key) return;
    if (companion.pending) {
      if (!deferred.some(item => item.runId === run.runId)) deferred.push(run);
      return;
    }
    const latest = await runs().status(run.runId).catch(() => null);
    if (!latest || latest.notified) return;
    const { defaultId, items } = await history.inventory().catch(() => ({ defaultId: null, items: [] }));
    const mainSession = defaultId ? items.find(item => item.id === defaultId) : null;
    const body = latest.status === 'done'
      ? String(latest.summary || '').trim().slice(0, 900)
      : `没做成：${String(latest.error || 'UNKNOWN')}`;
    const prompt = [
      contextOpen,
      '这一条不是用户发言，是我另一头刚干完活回来的一轮。',
      `活是「${latest.projectTitle}」那件，${latest.status === 'done' ? '做完了' : '没做成'}：`,
      body,
      '这一轮只做一件事：用两三句话把结果讲给用户（做完什么、有没有问题），用「我」说；不要整段贴回执，不要问要不要继续。',
      contextClose,
    ].join('\n');
    try {
      await engine.run(store.config, companion.key, prompt, () => {}, false, mainSession ? { existingSession: mainSession } : {});
      await runs().reported([latest.runId]);
    } catch {
      // Nothing to say: leave notified=false; next turn's opening mentions it again.
    }
  };
  const announce = run => {
    if (!run) return Promise.resolve();
    return enqueue(() => runOne(run));
  };
  announce.flush = () => {
    if (companion.pending || !deferred.length) return Promise.resolve();
    const batch = deferred.splice(0, deferred.length);
    return batch.reduce((chain, item) => chain.then(() => announce(item)), Promise.resolve());
  };
  return announce;
}

/**
 * How a worker runs: a separate engine instance, released when done. The new instance
 *
 * does not inherit authorized folders or the command channel (roots live in the main
 * engine's memory) — otherwise the worker answers no file access this turn, a fake
 * failure easily mistaken for a model limit.
 */
export function createRunWorker({ store, engine, history, runs, key, createEngine }) {
  return async run => {
    if (!store.config || !key()) throw new Error('MODEL_NOT_CONFIGURED');
    const target = await history.target(run.projectId);
    const worker = createEngine(store);
    await worker.init();
    worker.files = engine.files;
    worker.commands = engine.commands;
    try {
      // Streaming dumps and tool messages count as activity, so long tasks don't read as stuck.
      const beat = () => { void runs().touch(run.runId).catch(() => {}); };
      const reply = await worker.run(store.config, key(), run.task, beat, false, {
        existingSession: target,
        onMessage: beat,
        // A worker may not write memory, delegate further, or pop cards: nobody is watching its side.
        delegated: true,
      });
      const summary = typeof reply === 'string' ? reply : reply?.text || '';
      await runs().finish(run.runId, { status: 'done', summary });
    } finally {
      await worker.dispose?.();
    }
  };
}

/**
 * Two doors for the main session: delegate and inspect. Workers don't get them,
 * or delegation could nest forever.
 */
export function projectTools(runs) {
  const describe = run => ({
    runId: run.runId,
    project: run.projectTitle,
    projectId: run.projectId,
    workspace: run.workspace || null,
    status: run.status,
    idleSeconds: run.idleSeconds ?? null,
    task: run.task,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    report: run.summary,
    error: run.error,
  });
  return [
    {
      name: 'delegate_project',
      label: '派给项目',
      description: '把一件具体的事派给某个项目会话去做，立即返回，不用等它做完；做完的结果用 project_report 取回。项目由 id 或标题指定，只认已登记的项目；同名或有歧义时不替你选，会把候选报回来。派活不改变用户原有授权：执行体的文件与命令权限跟主会话一致，项目绑了目录就以那个目录为工作区。',
      usage: {
        when: '用户把一件明确的事交给某个项目去做（例如「让小红书那个项目把关注作者补上」）。不确定是哪个项目时先看名单，不要拿最像的名字硬派。',
        workflow: [
          '确认项目：id 或完整标题；不知道有哪些就先看 project_report 给出的名单。',
          '把任务写成一件可交付的事，带上验收标准；不要只说「继续」。',
          '立即向用户confirm已经派出去，不要假装它已经做完。',
          '用户问进度或下一轮开始时，用 project_report 取回结果再汇报。'
        ],
      },
      parameters: Type.Object({
        project: Type.String({ minLength: 1, maxLength: 120 }),
        task: Type.String({ minLength: 1, maxLength: 4000 }),
      }),
      execute: async (_id, args) => {
        const run = await runs.start({ project: args.project, task: args.task });
        return jsonToolResult({
          accepted: true,
          runId: run.runId,
          project: run.projectTitle,
          projectId: run.projectId,
          workspace: run.workspace || null,
          note: `「${run.projectTitle}」那件我还在弄。弄完了会说，你也可以让我用 project_report 取回执。`,
        });
      },
    },
    {
      name: 'project_report',
      label: '项目进度与回执',
      description: '查我自己分头做的那部分的进度与结果。不带参数时给出名单与最新状态；带 runId 时给出那一次的完整回执。回执是原话，不是二次总结；失败会带上原因。',
      parameters: Type.Object({ runId: Type.Optional(Type.String({ maxLength: 120 })) }),
      execute: async (_id, args) => {
        const roster = await runs.roster();
        if (args.runId) {
          const run = await runs.status(args.runId);
          return jsonToolResult({ ...describe(run), roster });
        }
        const list = await runs.list();
        return jsonToolResult({
          roster,
          runs: list.slice(0, 20).map(describe),
          note: roster.length ? undefined : '还没有项目。先在侧栏右键一条会话「把这个会话设为项目」。',
        });
      },
    },
  ];
}
