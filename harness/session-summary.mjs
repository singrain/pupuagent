import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/// 会话列表要的那几样东西，不去读整个文件。
///
/// `SessionManager.list` 会把每个会话从第一行读到最后一行为止——因为除了标题和
/// 时间，它还要把全文拼成一个搜索用的字符串。那份字符串没有任何调用方在用，
/// 但代价是实打实的：会话一多、单个文件一长（主会话上百兆），每刷一次列表都要
/// 把这些字节重新读一遍、逐行 JSON.parse 一遍。切一次会话要刷好几次列表，
/// 卡顿就是这么来的。
///
/// 这里只读两处：开头几行拿 header 和标题，结尾一小段拿最后的活动时间。
/// 中途可能出现的 `session_info`（改名）落在这两段之外的情况——那就用开头的
/// header 兜住，不做全文扫描。
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 256 * 1024;

/// 从一行里取出条目。格式不对就当没有，不抛。
const parseLine = line => {
  if (!line.startsWith('{')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/// 一条消息的「活动时间」。行内的 timestamp 是毫秒数，外层是 ISO 字符串。
const activityOf = entry => {
  const raw = entry?.message?.timestamp ?? entry?.timestamp;
  const at = typeof raw === 'number' ? raw : Date.parse(raw ?? '');
  return Number.isFinite(at) ? at : null;
};

/// 从一段文本里挑出标题和最后活动时间，写进 result。
const scanChunk = (text, result, { earliest }) => {
  for (const line of text.split('\n')) {
    const entry = parseLine(line);
    if (!entry) continue;
    if (!result.header) {
      if (entry.type !== 'session') continue;
      result.header = entry;
      const headerTime = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
      if (Number.isFinite(headerTime)) result.lastActivity = Math.max(result.lastActivity ?? 0, headerTime);
      continue;
    }
    // 改名写的是 `session_info`。开头的那段是最近的改名，结尾的更近，所以按读到的顺序覆盖。
    if (entry.type === 'session_info') {
      result.name = entry.name?.trim() || undefined;
      continue;
    }
    if (entry.type !== 'message') continue;
    result.messageCount++;
    const at = activityOf(entry);
    if (at !== null && (earliest || at > (result.lastActivity ?? 0))) {
      result.lastActivity = Math.max(result.lastActivity ?? 0, at);
    }
    // 没起过名的会话靠第一句用户消息当标题。它就在开头那段里，不必为此读全文。
    if (!result.firstMessage && entry.message?.role === 'user') {
      const textContent = textOf(entry.message);
      if (textContent) result.firstMessage = textContent;
    }
  }
};

/// 一条消息里的文字。和 SessionManager 的取法一致：字符串直接用，块状只取 text 块。
const textOf = message => {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text').map(block => block.text).join('\n');
};

/// 一条会话的列表信息。读不出来就返回 null，让调用方跳过它——这和原来的行为一致。
export async function sessionSummary(filePath) {
  let stats;
  try {
    stats = await stat(filePath);
  } catch {
    return null;
  }
  const result = { path: filePath, header: null, name: undefined, messageCount: 0, lastActivity: null, firstMessage: '' };

  // 开头一段：header、标题，以及短会话的全部内容。
  try {
    const head = await readRange(filePath, 0, Math.min(HEAD_BYTES, stats.size));
    scanChunk(head, result, { earliest: false });
  } catch {
    return null;
  }
  if (!result.header) return null;

  // 长文件再补结尾一段：最后的活动时间在这里，条数也顺带补上。
  // 短文件已经整条读过了，不必重复。
  if (stats.size > HEAD_BYTES) {
    const from = Math.max(0, stats.size - TAIL_BYTES);
    try {
      const tail = await readRange(filePath, from, stats.size - from);
      // 起点可能落在某一行中间，先丢掉不完整的那一行。
      const text = from > 0 ? tail.slice(tail.indexOf('\n') + 1) : tail;
      scanChunk(text, result, { earliest: false });
    } catch {
      // 结尾读不到不影响列表：用开头那段的结果，只是时间可能旧一点。
    }
  }

  const header = result.header;
  const headerTime = typeof header.timestamp === 'string' ? Date.parse(header.timestamp) : NaN;
  const modified = result.lastActivity
    ? new Date(result.lastActivity)
    : Number.isFinite(headerTime)
      ? new Date(headerTime)
      : stats.mtime;

  return {
    path: filePath,
    id: header.id,
    cwd: typeof header.cwd === 'string' ? header.cwd : '',
    name: result.name,
    parentSessionPath: header.parentSession,
    created: new Date(header.timestamp),
    modified,
    messageCount: result.messageCount,
    // 全文搜索用的那个字符串没有调用方，这里不再拼。依赖它的地方会立刻暴露，
    // 比一直默默为它读上百兆要强。
    firstMessage: result.firstMessage || '(no messages)',
  };
}

/// 读文件的一段。位置和长度都是字节。
const readRange = async (filePath, position, length) => {
  if (length <= 0) return '';
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close().catch(() => {});
  }
};

/// 扫一个会话目录，返回列表信息。顺序和原来一致（新的在前）。
export async function sessionSummaries(directory) {
  let names;
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const files = names
    .filter(name => name.endsWith('.jsonl'))
    .sort((a, b) => b.localeCompare(a))
    .map(name => join(directory, name));
  const summaries = await Promise.all(files.map(file => sessionSummary(file).catch(() => null)));
  return summaries.filter(Boolean);
}
