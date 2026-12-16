// An overfull turn is the real reason long sessions hit rate limits: compaction only
// runs between turns, and one turn's file reads and test output can pass 100k chars.
//
// This puts a char budget on what is sent to the model: over budget, the oldest tool
// output is trimmed to head + tail + a note. The record on disk is untouched — info
// is not lost, just no longer re-sent every turn.

/** Char cap for a whole turn sent to the model. A 1M window fits four 1500-line files. */
export const TURN_CHAR_BUDGET = 300_000;
/** Over this length a tool output gets trimmed: head, tail, middle omitted. 60k keeps ~87% of a 1500-line file. */
export const SINGLE_TOOL_KEEP_CHARS = 60_000;
/** When still over budget, older tool output is cut to this much. */
export const OLD_TOOL_KEEP_CHARS = 20_000;

// This turn's own tool output may keep this much when trimmed — it is what I am working on.
export const CURRENT_TURN_KEEP_CHARS = 60_000;
/** Head share: the tail usually carries conclusions, errors and test summaries, so it keeps more. */
const HEAD_SHARE = 1 / 3;

/**
 * Scale the budget with the model window. A fixed value is too tight for 1M and
 * too loose for 128k: take 30% of the window in chars (~2.5 chars/token) and cap
 * at TURN_CHAR_BUDGET.
 */
export function budgetForContext(contextWindow) {
  const window = Number(contextWindow);
  if (!Number.isFinite(window) || window <= 0) return TURN_CHAR_BUDGET;
  return Math.min(TURN_CHAR_BUDGET, Math.round(window * 0.3));
}

/** How much each kind of tool output keeps. Shrinks with the window, with a readable floor. */
export function keepsForBudget(budget) {
  const size = Math.max(1, Number(budget) || TURN_CHAR_BUDGET);
  return {
    single: Math.min(SINGLE_TOOL_KEEP_CHARS, Math.max(8_000, Math.round(size * 0.2))),
    old: Math.min(OLD_TOOL_KEEP_CHARS, Math.max(600, Math.round(size * 0.07))),
    current: Math.min(CURRENT_TURN_KEEP_CHARS, Math.max(2_000, Math.round(size * 0.2))),
  };
}

const isText = block => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string';

/** Chars in one message, counting only text that is really sent. */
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

/** Head and tail, a note in the middle. Short enough returns as-is. */
export function squeezeText(text, keep = SINGLE_TOOL_KEEP_CHARS) {
  if (text.length <= keep) return { text, removed: 0 };
  const head = Math.floor(keep * HEAD_SHARE);
  const tail = keep - head;
  return {
    text: `${text.slice(0, head)}${omission(text.length - keep)}${tail > 0 ? text.slice(-tail) : ''}`,
    removed: text.length - keep,
  };
}

/** Collect all tool output blocks, oldest to newest. */
function toolBlocks(messages) {
  const found = [];
  messages.forEach((message, messageIndex) => {
    const content = message?.content;
    if (typeof content === 'string') return;
    if (!Array.isArray(content)) return;
    // A tool result may be a standalone toolResult message or a block inside another role.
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
 * Fit a turn into the budget — deterministic: trim oldest first until it fits.
 *
 * Same input always yields the same output, or the upstream prompt cache is
 * invalidated every turn and the saving is lost.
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
  // Pass one: trim only clearly oversized entries, keeping detail.
  for (const spot of blocks) {
    if (total <= budget) break;
    const text = textAt(spot);
    if (text.length <= keeps.single) continue;
    const squeezed = squeezeText(text, keeps.single);
    put(spot.messageIndex, spot.blockIndex, squeezed.text);
    total -= squeezed.removed;
  }
  // Pass two: if still over, old tool output shrinks to a line. Earlier turns go to
  // the floor; this turn's blocks keep more — 600 chars won't hold a file's start.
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
