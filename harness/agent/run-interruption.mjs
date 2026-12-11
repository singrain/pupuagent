// Host status is durable UI history, not a model answer or a fresh task instruction.
// Keep provider bodies, credentials and raw command output out of this record.
export const interruptionType = 'pupu-run-interrupted';

// 哪些失败值得再试一次。判据只有一条：**再跑一遍有没有可能不一样**。
//
// 限流、超时、连接断、模型吐了个空的——都是“此刻不顺”，过一会儿就好了，
// 让用户为此重说一遍「继续」是不合理的：他没有做错任何事，也没有新信息能提供。
//
// 反过来，密钥错和上下文超长，重跑一百遍也是同一个结果。这种就不是“重试”，
// 是“要用户去改设置或换会话”——叫他自己再说一次「继续」只是在浪费他的时间。
const RECOVERABLE = new Set(['TIMEOUT', 'RATE_LIMIT', 'CONNECTION', 'EMPTY_RESPONSE', 'MODEL_ERROR']);

export function interruptionStatus(error, { stopped = false, timedOut = false, commandCount = 0 } = {}) {
  const message = String(error?.message || '');
  const code = stopped ? 'CANCELLED' : timedOut || /MODEL_RESPONSE_TIMEOUT/.test(message) ? 'TIMEOUT'
    : /REQUEST_ABORTED|request aborted/i.test(message) ? 'CANCELLED'
    : /401|403|api.?key|authentication|unauthorized/i.test(message) ? 'AUTH'
    : /429|rate.limit|quota/i.test(message) ? 'RATE_LIMIT'
    : /RESPONSE_TRUNCATED|CONTEXT_RECOVERY_FAILED|context.*(?:length|overflow)/i.test(message) ? 'CONTEXT'
    : /EMPTY_RESPONSE/.test(message) ? 'EMPTY_RESPONSE'
    : /fetch failed|network|connection|ECONN|socket|502|503|504|overloaded/i.test(message) ? 'CONNECTION'
    : 'MODEL_ERROR';
  const reason = { TIMEOUT: '等模型回复超时了', AUTH: '模型服务的身份验证没通过',
    RATE_LIMIT: '模型服务暂时限流或额度不足', CONTEXT: '模型没能处理完这次上下文',
    EMPTY_RESPONSE: '模型没有返回有效内容', CONNECTION: '和模型的连接没接上',
    MODEL_ERROR: '模型后续回复出了问题' }[code];

  // 两类失败，两种说法。
  //
  // 可恢复的那几种，内置重试已经自动试过几遍了。再叫用户说「继续」，他并不知道
  // 已经试过——听上去像是第一次失败就推给他了。所以要说清：按钮已经按过一次。
  //
  // 不可恢复的那两种，重跑一万遍也是同一个结果，而用户是唯一能解决它的人。
  // 与其让他白说一句「继续」，不如直接告诉他要去改什么。
  const text = code === 'CANCELLED'
    ? '好，这次先停下啦。已执行的操作和结果都保留着。'
    : code === 'AUTH'
      ? '刚才的命令结果都保留着，不过模型服务的身份验证没通过。去设置里检查一下密钥，改好之后说「继续」。'
    : code === 'CONTEXT'
      ? '刚才的命令结果都保留着，不过这一轮的上下文太长了，模型吃不下。新开一个会话接着说会顺一点。'
    : `刚才的命令结果都保留着。${reason}，我已经自动重试过几次了。这轮还没做完，过一会儿你说「继续」，或者这会儿直接再说一遍都行。`;
  return {
    code, commandCount, text,
    status: code === 'CANCELLED' ? 'cancelled' : 'interrupted',
    // 这一条决定接下来是“我自己再来一次”还是“交给你”。
    recoverable: RECOVERABLE.has(code),
  };
}
