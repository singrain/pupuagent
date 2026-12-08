import { open } from 'node:fs/promises';

/// 一条会话里还有没有「事」等着人看。
///
/// 不数回复条数：一个任务中间会来回几十轮，按条数会算成几十，那跟人的直觉对不上。
/// 一件事只该占一位，所以这里只回答是 / 否——有人写进来之后、你看之前，就是一条未读。
///
/// 用户自己说的话不算，否则刚打完一句就会被自己提醒一次。
///
/// 从文件末尾往前读：只要找到最后一条 assistant 消息，就能回答「上一次回复是什么时候」，
/// 整条判断就结束了。以前是把整个文件 readFile 下来逐行 JSON.parse —— 一个上百兆的
/// 会话光读它就够卡一次切会话，而在 `inventory` 里这是对每个会话都做一遍的。
/// 读不到或格式不对的行直接跳过：算不出来就当没有，不要凭空报一个数。
const CHUNK = 64 * 1024;
/// 末尾这么多字节里连一行 assistant 消息都没有，就当它没有未读。
/// 正常会话最后一条回复不会离文件尾这么远；真有那么远，读下去也不划算。
const MAX_TAIL = 1024 * 1024;

export async function hasUnreadMessages(path, readAt) {
  const since = readAt ? Date.parse(readAt) : 0;
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    return false;
  }
  try {
    const { size } = await handle.stat();
    if (!size) return false;
    let position = size;
    let carry = Buffer.alloc(0);
    let examined = 0;
    while (position > 0 && examined < MAX_TAIL) {
      const length = Math.min(CHUNK, position);
      position -= length;
      examined += length;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, position);
      // 前半截可能是一行的中间部分，留到下一轮和更早的数据拼起来。
      const text = (buffer.toString('utf8') + carry);
      const lines = text.split('\n');
      carry = position > 0 ? lines.shift() ?? '' : '';
      // 倒着看：最新的消息在最后，找到就够。
      for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index];
        if (!line.startsWith('{')) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (entry?.type !== 'message' || entry.message?.role !== 'assistant') continue;
        // 行内的 message.timestamp 是毫秒数，外层的 timestamp 是 ISO 字符串；两种都要能用。
        const raw = entry.message.timestamp ?? entry.timestamp;
        const at = typeof raw === 'number' ? raw : Date.parse(raw ?? '');
        // 最后一条回复就是这条会话的最新动静：比看过的点新，才算未读。
        return Number.isFinite(at) && at > since;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    await handle.close().catch(() => {});
  }
}
