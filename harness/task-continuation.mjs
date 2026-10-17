import { Type } from '@earendil-works/pi-ai';

export const taskExecutionPrompt = `执行用户已授权的任务时，持续使用工具完成修改、验证及要求的交付；中间进度不是任务结束，不要只说“接着做”就停止。普通聊天直接回答即可。
多步骤任务需要暂停或收尾时，先调用 report_task_state：还有明确且已授权的步骤则 continue，并填写 next_step，随后继续用工具执行；全部完成则 completed；确实需要用户补充或授权则 awaiting_user；工具或环境无法恢复则 blocked。reason 必须说明实际依据。状态只是你的声明，不是验证结果，不增加权限；不得用状态工具绕过取消、失败、权限或重复执行有副作用的操作。`;

// One controller per prompt. Claims are deliberately not persisted or taken from
// transcript text: an old conversation cannot authorize a new continuation.
export function createTaskContinuation({ maxRequests = 3, maxMs = 300000,
  now = () => performance.now() } = {}) {
  let session, agent, previousStream, previousFinish;
  let claim = null, progress = 0, previousProgress = null;
  let started = null, extraRequests = 0, stopped = false, timer;
  let haltReason = null;
  const halt = reason => { haltReason ??= reason; claim = null; };
  const tool = {
    name: 'report_task_state', label: '任务进度',
    description: '声明本轮任务状态。未完成且可继续时报告 continue 和具体 next_step，然后继续执行。不会执行动作或授予权限；completed 仍须以验证结果为依据。',
    parameters: Type.Object({
      state: Type.Union(['continue', 'completed', 'awaiting_user', 'blocked'].map(s => Type.Literal(s))),
      reason: Type.String({ minLength: 1, maxLength: 512 }),
      next_step: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    }, { additionalProperties: false }),
    execute: async (_id, args, signal) => {
      const validText = v => typeof v === 'string' && v.trim().length > 0 && [...v].length <= 512;
      const valid = args && Object.keys(args).every(k => ['state', 'reason', 'next_step'].includes(k))
        && ['continue', 'completed', 'awaiting_user', 'blocked'].includes(args.state)
        && validText(args.reason)
        && (args.state === 'continue' ? validText(args.next_step) : !('next_step' in args));
      if (!valid || stopped || signal?.aborted) {
        claim = null;
        return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: valid ? 'RUN_STOPPED' : 'INVALID_STATE_REPORT' }) }], details: {}, isError: true };
      }
      claim = { ...args };
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, received: args.state, verified: false }) }], details: {} };
    },
  };
  function attach(target) {
    session = target;
    agent = session.agent;
    previousStream = agent.streamFunction;
    agent.streamFunction = (...args) => {
      if (started !== null) {
        if (stopped || now() - started >= maxMs || extraRequests >= maxRequests) {
          halt(stopped ? 'stopped' : 'budget');
          throw new Error('TASK_CONTINUATION_LIMIT');
        }
        extraRequests++;
      }
      return previousStream.apply(agent, args);
    };
    previousFinish = agent.finishTurn;
    agent.finishTurn = async (turn, signal) => {
      const previous = await previousFinish?.call(agent, turn, signal);
      if (previous?.action === 'end') { claim = null; return previous; }
      if (stopped || signal?.aborted) return { action: 'end' };
      if (previous) return previous;
      // finishTurn also runs after EVERY tool batch. Natural tool execution must
      // retain its original unlimited loop; spend no continuation budget there.
      if (turn.message.stopReason !== 'stop' || turn.message.content.some(b => b.type === 'toolCall')) return;
      if (claim?.state !== 'continue') return;
      claim = null; // consume, never reuse a stale request after another answer
      if (started !== null && (extraRequests >= maxRequests || now() - started >= maxMs)) { halt('budget'); return; }
      if (previousProgress !== null && progress === previousProgress) { halt('no_progress'); return; }
      previousProgress = progress;
      if (started === null) {
        started = now();
        timer = setTimeout(() => { halt('budget'); stopped = true; void session.abort(); }, maxMs);
        timer.unref?.();
      }
      return { action: 'continue' };
    };
  }
  return {
    tool, attach,
    recordTool(event) {
      if (!['report_task_state', 'notify_codex', 'current_time'].includes(event.toolName) && !event.isError) progress++;
    },
    stop() { stopped = true; claim = null; },
    get haltReason() { return haltReason; },
    get incompleteReply() {
      if (!haltReason) return null;
      return haltReason === 'no_progress'
        ? '这轮任务还没完成：续做没有产生实际工具进展，已暂停以避免空转。已完成的操作已保留。'
        : '这轮任务还没完成：已达到本轮额外续做的时间或请求上限。已完成的操作已保留，可以继续剩余步骤。';
    },
    dispose() { clearTimeout(timer); claim = null; if (agent) { agent.finishTurn = previousFinish; agent.streamFunction = previousStream; } },
  };
}
