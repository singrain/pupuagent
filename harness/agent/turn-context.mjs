// The per-turn block that carries everything which changes between requests: authorized folders,
// the effective tool registry, the clock and the recalled memories. It travels at the end of the
// user turn instead of inside the system prompt, because provider prefix caching is decided by the
// first token that differs — the same content in the system prompt billed the whole conversation at
// miss price on every call.
//
// Marked so the chat reader can drop it: the user asked a question, they did not write this.

export const CONTEXT_OPEN = '[PUPU-CONTEXT]';
export const CONTEXT_CLOSE = '[/PUPU-CONTEXT]';

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const block = new RegExp(`\\n*${escape(CONTEXT_OPEN)}[\\s\\S]*?${escape(CONTEXT_CLOSE)}`, 'g');

/** Remove the internal block. Text without the marker is returned untouched. */
export function stripTurnContext(text) {
  const value = String(text ?? '');
  if (!value.includes(CONTEXT_OPEN)) return value;
  return value.replace(block, '').trimEnd();
}

// 图片被缩放时，SDK 会在消息里插一段尺寸换算说明（`[Image: original 2120x1520,
// displayed at 2000x1434. Multiply coordinates by 1.06 ...]`）。它是给模型看的定位信息，
// 不是用户打的字。
//
// 留着它的代价不是难看那么简单：界面那条消息是本地乐观插入的，文字是用户原文；
// 后端落盘后再读回来，文字多出这一段，两边就对不上了。对齐靠的是 role + text，
// 对不上就当成本地更新，于是同一句话在屏幕最后又出现一次，而且每次刷新都再追加
// 一份。大图（超过 2000px）才有这句，小图没有——所以看起来像“有时重复有时不重复”。
const DIMENSION_NOTE = /\s*\[Image: original \d+x\d+, displayed at \d+x\d+\.[^\]]*\]/g;

export function stripImageDimensionNote(text) {
  const value = String(text ?? '');
  if (!value.includes('[Image: original')) return value;
  return value.replace(DIMENSION_NOTE, '').trimEnd();
}
