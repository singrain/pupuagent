import { readFile } from 'node:fs/promises';

/// 一条会话里还有没有「事」等着人看。
///
/// 不数回复条数：一个任务中间会来回几十轮，按条数会算成几十，那跟人的直觉对不上。
/// 一件事只该占一位，所以这里只回答是 / 否——有人写进来之后、你看之前，就是一条未读。
///
/// 用户自己说的话不算，否则刚打完一句就会被自己提醒一次。
/// 直接逐行读文件而不走 SessionManager：`inventory` 每次都要给每个会话算，
/// 用 SessionManager 会把整个会话载进内存，而且它和 `open()` 共用读取路径。
/// 读不到或格式不对的行直接跳过：算不出来就当没有，不要凭空报一个数。
export async function hasUnreadMessages(path, readAt) {
  const since = readAt ? Date.parse(readAt) : 0;
  let text;
  try { text = await readFile(path, 'utf8'); } catch { return false; }
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry?.type !== 'message' || entry.message?.role !== 'assistant') continue;
    // 行内的 message.timestamp 是毫秒数，外层的 timestamp 是 ISO 字符串；两种都要能用。
    const raw = entry.message.timestamp ?? entry.timestamp;
    const at = typeof raw === 'number' ? raw : Date.parse(raw ?? '');
    if (Number.isFinite(at) && at > since) return true;
  }
  return false;
}
