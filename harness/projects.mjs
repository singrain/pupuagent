import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { jsonToolResult } from './tool-result.mjs';

/**
 * 派活的账本与路由。
 *
 * 路由只做确定性的判断：项目由 id 认，不由名字猜。名字对不上、或者对上了两个，
 * 一律拒绝并把候选交回去——「挑了个最像的」这种失败方式，用户是看不出来的。
 *
 * 执行体是同一个后端进程里的一次独立引擎实例，不是子进程：模型密钥只活在进程内存里
 * （由宿主注入，不落盘），子进程拿不到它，也就无从认证。实例用完即释放，不与主会话
 * 共享状态；「并发 3」就是三个实例。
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

/** 一条记录对外的样子：进行中的带上「多久没动静」，这就是「在跑」与「卡死」的分界线。 */
function withIdle(run) {
  if (!run || run.status !== 'running') return run;
  const last = Date.parse(run.updatedAt || run.startedAt) || Date.now();
  return { ...run, idleSeconds: Math.max(0, Math.round((Date.now() - last) / 1000)) };
}

/**
 * 把一个输入解析成唯一的一条项目会话。
 * - 形如 id 的先按 id 精确匹配；
 * - 否则按标题匹配，命中多条就是歧义，绝不替用户选。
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
   * @param {string} root 应用数据根
   * @param {{history: {inventory: () => Promise<{items: object[]}>, target: (id: string) => Promise<object>},
   *          runWorker: (run: object) => Promise<void>}} options
   */
  constructor(root, { history, runWorker, onFinish = null }) {
    this.root = root;
    this.history = history;
    this.runWorker = runWorker;
    // 干完之后的回调：让主会话主动开口。不是「等人来问」——交付好了却没人说一声，
    // 看上去就跟没做一样。
    this.onFinish = onFinish;
    this.dir = join(root, RUN_DIR);
    // 本进程里真正在跑的 runId。进程没了它就没了，这正是「重启后不会假装还在跑」的依据。
    this.active = new Set();
    // 心跳写盘节流用：runId → 上次落盘时刻。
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

  /** 全量记录，新的在前。目录不存在就是没有派过活。 */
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
        // 半个文件不算一次派活：读不出来的记录不该变成一条假的进行中。
      }
    }
    return runs.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  }

  /** 还活着的派活。写着 running 但本进程并没有在跑它，就是上次进程留下的。 */
  async live() {
    const runs = await this.list();
    return runs.filter(run => !TERMINAL.has(run.status) && this.active.has(run.runId));
  }

  /**
   * 派活。立即返回 runId，执行体在后台跑，这一轮对话不用等它。
   */
  async start({ project, task }) {
    const wanted = clean(task);
    if (!wanted) throw fail('TASK_EMPTY', '没有说要它做什么。');
    if (wanted.length > 4000) throw fail('TASK_TOO_LARGE', '这次交代太长了，请拆成一件事一件地说。');

    const { items } = await this.history.inventory();
    const target = resolveProject(items, project);

    const live = await this.live();
    // 同一条会话不能有两张嘴在说话：两个执行体写同一份会话文件，历史会串。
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
    // 派出去那一刻就算一次心跳：开头这几秒不该再写一次同样的时间。
    this.touched.set(run.runId, Date.now());

    // 不 await：派活是异步的，主会话立刻能继续聊天。跑完由 finish 落到账本。
    Promise.resolve()
      .then(() => this.runWorker({ ...run }))
      .catch(async error => {
        await this.finish(run.runId, { status: 'failed', error: clean(error?.message || error) }).catch(() => {});
      })
      .finally(() => this.active.delete(run.runId));

    return run;
  }

  /**
   * 查一次。写着 running 却没在本进程跑，说明是上次进程留下的残局，
   * 记成失败而不是永远进行中——否则这个项目会被一条幽灵记录永久占住。
   */
  async status(runId) {
    const run = await this._read(runId);
    if (TERMINAL.has(run.status) || this.active.has(run.runId)) return withIdle(run);
    return this._write({ ...run, status: 'failed', endedAt: new Date().toISOString(), error: 'INTERRUPTED' });
  }

  /** 收尾：执行体自己调用。只允许从进行中改成终态，重复收尾不覆盖已有结果。 */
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
      // 跑完了不等于交代了。留着这个标记，主会话下一次开口就能自己提起来——
      // 否则交付得好好的活只能等用户想起问一句，看上去就像没做完。
      notified: false,
    });
    if (this.onFinish) Promise.resolve().then(() => this.onFinish(done)).catch(() => {});
    return done;
  }

  /// 已经跑完、还没告诉主会话的那些。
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
        // 一份读不动的账不影响别的
      }
    }
    return runs.sort((a, b) => String(a.endedAt || '').localeCompare(String(b.endedAt || '')));
  }

  /** 给主会话每轮开头用的一段话。没有可说的事就返回空。 */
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

  /// 报过一次就不再提：不然每轮都在催同一件事。
  async reported(ids) {
    for (const id of ids) {
      const run = await this._read(id).catch(() => null);
      if (!run) continue;
      await this._write({ ...run, notified: true }).catch(() => {});
    }
  }

  /**
   * 摸一下：执行体还活着、还在干活。
   *
   * 没有这个，账本上「在跑第 5 分钟」与「卡死第 5 分钟」长得一模一样——
   * 而这种长相会让人（包括写它的人）把正常运行误判成挂死。
   * 写盘节流到 5 秒一次：一轮里 delta 是几十上百条，不值得每条都落一次盘。
   */
  async touch(runId) {
    const now = Date.now();
    if (now - (this.touched.get(runId) || 0) < 5000) return null;
    this.touched.set(runId, now);
    const run = await this._read(runId).catch(() => null);
    if (!run || TERMINAL.has(run.status)) return run;
    return this._write({ ...run, updatedAt: new Date(now).toISOString() });
  }

  /** 交给主会话看的名单：只给项目，不给一切会话。 */
  async roster() {
    const { items } = await this.history.inventory();
    return items
      .filter(item => item.kind === 'project')
      .map(item => ({ id: item.id, title: clean(item.title), brief: clean(item.project?.brief), root: item.project?.root || '' }));
  }

  /** 这条会话上现在有没有后台派活在写。同一份会话文件不能两头同时写。 */
  async busyFor(sessionId) {
    if (!sessionId) return null;
    const live = await this.live();
    return live.find(run => run.projectId === sessionId) || null;
  }

  /**
   * 一轮对话开始前的派活门卫：
   * 1) 目标会话正在后台跑派活 → 直接拦住，防止前台与执行体同时写同一份 .jsonl；
   * 2) 只有 Mac 主会话才是调度方，才拿派活工具和待通报回执；切到项目会话或子会话时不给工具、也不提前把回执领走。
   */
  async prepareTurn({ sessionId = null, defaultId = null, remoteSession = false } = {}) {
    const busy = sessionId ? await this.busyFor(sessionId) : null;
    if (busy) {
      throw fail('PROJECT_BUSY', `「${busy.projectTitle}」正在后台处理上一件派活（${busy.runId}），等做完再聊。`);
    }
    const isMain = !remoteSession && (!sessionId || !defaultId || sessionId === defaultId);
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
 * 派活完成后的主动通报器。
 *
 * 1) 排进主串行队列：如果主会话正在忙，等当前这轮结束立刻补报，而不是直接丢掉；
 * 2) 报之前再核一次账本：如果刚才那一轮已经顺带报过了（notified=true），不再重复开口；
 * 3) 显式绑回主会话（defaultId）：哪怕用户此刻在侧栏切到了别的会话，通报也只写进主会话。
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
      // 说不上就不说：留着 notified=false，下一轮开头还会提一次。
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
 * 执行体怎么跑：一次独立引擎实例，干完即释放。
 *
 * 关键一点是新实例不继承授权目录与命令通道——roots 只活在内存里（宿主 set_roots
 * 注入给主引擎），新引擎自己 init 出来的是空的。不接过来，执行体就会回一句
 * 「本轮没有文件读取能力」，那是最容易被误认为「模型能力不行」的假故障。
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
      // 流式输出和工具消息都算「还在动」：账本上才不会把长任务读成挂死。
      const beat = () => { void runs().touch(run.runId).catch(() => {}); };
      const reply = await worker.run(store.config, key(), run.task, beat, false, {
        existingSession: target,
        onMessage: beat,
        // 执行体不许写记忆、不许再派活、不许弹卡片：没人在它那一头看着。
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
 * 主会话手里的两个口子：派活、查活。
 * 执行体（自己）不拿这两个工具，否则派活可以无限套娃。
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
