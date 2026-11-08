import { readFile } from 'node:fs/promises';

/// 一个会话里「比 readAt 新的助手回复」有几条。
///
/// 这里直接逐行读文件，而不走 SessionManager：`inventory` 每次都要给每个会话算未读，
/// 用 SessionManager 打开会把整个会话载进内存，而且它和 `open()` 用同一套读取路径——多读一次
/// 就会把「读取瞬间追加的回复」提前吃掉，让快照标记和内容对不上。未读只需要时间戳，不需要正文。
///
/// readAt 不存在时说明从没打开过，整份都算未读；用户自己说的话永远不算。
/// 读不到或格式不对的行直接跳过：算不出来就不要乱报数字。
export async function countUnreadMessages(path, readAt) {
  const since = readAt ? Date.parse(readAt) : 0;
  let text;
  try { text = await readFile(path, 'utf8'); } catch { return 0; }
  let count = 0;
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry?.type !== 'message' || entry.message?.role !== 'assistant') continue;
    // 行内的 message.timestamp 是毫秒数，外层的 timestamp 是 ISO 字符串；两种都要能用。
    const raw = entry.message.timestamp ?? entry.timestamp;
    const at = typeof raw === 'number' ? raw : Date.parse(raw ?? '');
    if (Number.isFinite(at) && at > since) count += 1;
  }
  return count;
}
