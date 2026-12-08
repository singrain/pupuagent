// Host status is durable UI history, not a model answer or a fresh task instruction.
// Keep provider bodies, credentials and raw command output out of this record.
export const interruptionType = 'pupu-run-interrupted';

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
  const text = code === 'CANCELLED'
    ? '好，这次先停下啦。已执行的操作和结果都保留着。'
    : `刚才的命令结果都保留着，不过${reason}，这轮还没做完。你可以说「继续」，我会先核对已有结果，再接着处理剩下的事。`;
  return { code, commandCount, text, status: code === 'CANCELLED' ? 'cancelled' : 'interrupted' };
}
