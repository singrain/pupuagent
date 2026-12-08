// 一轮请求装得太满，是长会话撞限流配额的真正原因：压缩只在两轮之间发生，
// 而一轮里读文件、跑测试、打日志产生的工具输出是几十万字符量级，压缩拦不住它。
//
// 这里给"发给模型的那一份"装一个字符预算：超了就从最旧的工具输出开始压成
// 「头 + 尾 + 省略说明」。磁盘上的原始记录一个字都不动——信息没丢，只是不再
// 每一轮都把几十万字符重发一遍。

/** 整轮装进模型的上限（字符）。1M 窗口下装得下四份 1500 行的文件。 */
export const TURN_CHAR_BUDGET = 300_000;
/** 单条工具输出超过这个长度就压：留头留尾，中间省掉。60k 能留住一份 1500 行文件约 87% 的正文。 */
export const SINGLE_TOOL_KEEP_CHARS = 60_000;
/** 整轮仍然超预算时，越旧的工具输出只留这么多。 */
export const OLD_TOOL_KEEP_CHARS = 20_000;

// 这一轮自己的工具输出确实要压时，留这么多。它是我正在改的东西，不该比旧输出矮一截。
export const CURRENT_TURN_KEEP_CHARS = 60_000;
/** 头部占比：尾部通常是结论、报错和测试摘要，要留得比头部多。 */
const HEAD_SHARE = 1 / 3;

/**
 * 按模型窗口缩放预算。
 *
 * 固定值对 1M 窗口的模型太紧，对 128k 的模型又太松。取窗口的三成字符（代码大约
 * 2.5 字符一个 token，折成 token 就是窗口的一成多一点），再以 TURN_CHAR_BUDGET 封顶。
 */
export function budgetForContext(contextWindow) {
  const window = Number(contextWindow);
  if (!Number.isFinite(window) || window <= 0) return TURN_CHAR_BUDGET;
  return Math.min(TURN_CHAR_BUDGET, Math.round(window * 0.3));
}

/** 三种工具输出各自留多少。窗口小的时候等比缩小，但都留一个能看懂的底。 */
export function keepsForBudget(budget) {
  const size = Math.max(1, Number(budget) || TURN_CHAR_BUDGET);
  return {
    single: Math.min(SINGLE_TOOL_KEEP_CHARS, Math.max(8_000, Math.round(size * 0.2))),
    old: Math.min(OLD_TOOL_KEEP_CHARS, Math.max(600, Math.round(size * 0.07))),
    current: Math.min(CURRENT_TURN_KEEP_CHARS, Math.max(2_000, Math.round(size * 0.2))),
  };
}

const isText = block => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string';

/** 一条消息的字符量，只算真正会发出去的文字。 */
export function messageChars(message) {
  const content = message?.content;
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let size = 0;
  for (const block of content) if (isText(block)) size += block.text.length;
  return size;
}

export function messagesChars(messages) {
  let size = 0;
  for (const message of messages || []) size += messageChars(message);
  return size;
}

function omission(removed) {
  return `\n…（中间省略 ${removed} 字符。完整输出仍留在本次对话记录里；要细节就重跑同一条命令并加 grep/tail/head 过滤，或用 file_read 分页读取，不要整段重发。）\n`;
}

/** 留头留尾，中间换成一句说明。已经够短就原样返回。 */
export function squeezeText(text, keep = SINGLE_TOOL_KEEP_CHARS) {
  if (text.length <= keep) return { text, removed: 0 };
  const head = Math.floor(keep * HEAD_SHARE);
  const tail = keep - head;
  return {
    text: `${text.slice(0, head)}${omission(text.length - keep)}${tail > 0 ? text.slice(-tail) : ''}`,
    removed: text.length - keep,
  };
}

/** 收集所有工具输出块，按时间顺序（旧 → 新）。 */
function toolBlocks(messages) {
  const found = [];
  messages.forEach((message, messageIndex) => {
    const content = message?.content;
    if (typeof content === 'string') return;
    if (!Array.isArray(content)) return;
    // 工具结果既可能是独立的 toolResult 消息，也可能是别的角色里的块。
    const toolish = message.role === 'toolResult' || message.role === 'tool';
    content.forEach((block, blockIndex) => {
      if (!isText(block)) return;
      if (!toolish && block.type !== 'toolResult') return;
      found.push({ messageIndex, blockIndex, length: block.text.length });
    });
  });
  return found;
}

function replace(messages, spots) {
  return messages.map((message, messageIndex) => {
    const hit = spots.get(messageIndex);
    if (!hit) return message;
    const content = message.content.map((block, blockIndex) => hit.has(blockIndex) ? { ...block, text: hit.get(blockIndex) } : block);
    return { ...message, content };
  });
}

/**
 * 把这一轮压进预算。
 *
 * 顺序是确定的：先压最旧的那条，压到够为止。同样的输入永远得到同样的输出，
 * 否则每轮都要重算上游的 prompt 缓存，省下来的额度又会还回去。
 */
export function fitMessages(messages, { budget = TURN_CHAR_BUDGET } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const before = messagesChars(list);
  if (before <= budget) return { messages: list, before, after: before, changed: false, oversize: false };

  const spots = new Map();
  const put = (messageIndex, blockIndex, text) => {
    if (!spots.has(messageIndex)) spots.set(messageIndex, new Map());
    spots.get(messageIndex).set(blockIndex, text);
  };
  const keeps = keepsForBudget(budget);
  const blocks = toolBlocks(list).sort((a, b) => a.messageIndex - b.messageIndex || a.blockIndex - b.blockIndex);
  const textAt = spot => {
    const current = spots.get(spot.messageIndex)?.get(spot.blockIndex);
    return current ?? list[spot.messageIndex].content[spot.blockIndex].text;
  };

  let total = before;
  // 第一轮：只压明显过大的单条，保留信息量。
  for (const spot of blocks) {
    if (total <= budget) break;
    const text = textAt(spot);
    if (text.length <= keeps.single) continue;
    const squeezed = squeezeText(text, keeps.single);
    put(spot.messageIndex, spot.blockIndex, squeezed.text);
    total -= squeezed.removed;
  }
  // 第二轮：还超就把旧的工具输出压到只剩一行。两种待遇：上一轮及更早的直接压到最小；
  // 这一轮的块算「我正在用的东西」，即使要压也多留些——600 字符装不下一个文件的开头。
  const spare = 2;
  const lastUser = list.reduce((last, message, index) => (message.role === 'user' ? index : last), -1);
  const earlier = blocks.filter(spot => spot.messageIndex <= lastUser);
  const current = blocks.filter(spot => spot.messageIndex > lastUser);
  const victims = [
    ...earlier.map(spot => ({ spot, keep: keeps.old })),
    ...current.slice(0, Math.max(0, current.length - spare)).map(spot => ({ spot, keep: keeps.current })),
  ];
  for (const { spot, keep } of victims) {
    if (total <= budget) break;
    const text = textAt(spot);
    if (text.length <= keep) continue;
    const squeezed = squeezeText(text, keep);
    put(spot.messageIndex, spot.blockIndex, squeezed.text);
    total -= squeezed.removed;
  }

  const fitted = replace(list, spots);
  const after = messagesChars(fitted);
  return { messages: fitted, before, after, changed: after !== before, oversize: after > budget };
}
