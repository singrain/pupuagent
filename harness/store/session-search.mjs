import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { stripTurnContext, stripImageDimensionNote } from '../agent/turn-context.mjs';

/// 一段消息内容里的纯文字。和会话投影用的是同一套取法：只要 text 块，
/// 工具调用、思考、图片块都不算「聊过的话」。
const textOf = content => (typeof content === 'string' ? content
  : Array.isArray(content)
    ? content.filter(block => block && block.type === 'text').map(block => String(block.text ?? '')).join('\n')
    : '');

/// 屏幕上那条气泡里真正显示的字。用户消息里塞着的每轮上下文块是内部的东西，
/// 搜到它等于搜到一串用户没打过的字。
const bubbleText = text => stripImageDimensionNote(stripTurnContext(text));

/// 命中处前后各取一点：太短看不出上下文，太长会把侧栏那一行撑满。
export function snippetAround(text, at, length) {
  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + length + 60);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

/// Find one string inside one session file.
///
/// Two passes on purpose: a literal substring test on the raw JSON line is
/// orders of magnitude cheaper than decoding it, and a session file can hold
/// megabytes of image payload per line. Only the lines that mention the needle
/// are worth JSON.parse. The line test is necessary but not sufficient — it can
/// hit inside base64 or tool output — so the real match is decided again on the
/// text the person actually saw.
///
/// `limit` caps hits per session; `deadline` (epoch ms) is the caller's total
/// budget, and running out of it is reported as `partial` instead of silently
/// returning a short list.
export async function searchSessionFile(path, needle, { limit = 3, deadline = Infinity } = {}) {
  const lower = needle.toLowerCase();
  // 只有带拉丁字母时才需要大小写不敏感的那一遍；中文查询直接字面比较。
  const caseFold = /[a-z]/i.test(needle);
  const mentions = raw => (caseFold ? raw.toLowerCase().includes(lower) : raw.includes(needle));
  const hits = [];
  let partial = false;
  const stream = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const raw of lines) {
      if (hits.length >= limit) break;
      if (Date.now() > deadline) {
        partial = true;
        break;
      }
      if (!raw || !mentions(raw)) continue;
      let entry;
      try {
        entry = JSON.parse(raw);
      } catch {
        continue;
      }
      if (entry?.type !== 'message') continue;
      const role = entry.message?.role;
      if (role !== 'user' && role !== 'assistant') continue;
      // 换行压成空格再做位置计算：气泡里显示的本来就是一行摘要，
      // 而且在压缩后的字符串上算偏移，片段才不会跨着 \n 断开。
      const flat = bubbleText(textOf(entry.message.content)).replace(/\s+/g, ' ').trim();
      const at = flat.toLowerCase().indexOf(lower);
      if (at < 0) continue;
      hits.push({
        messageId: typeof entry.id === 'string' ? entry.id : null,
        role,
        snippet: snippetAround(flat, at, needle.length),
        at: typeof entry.timestamp === 'string' ? entry.timestamp : null,
      });
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  return { hits, partial };
}
