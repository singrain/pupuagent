// 压缩把正文换成了摘要，正在改的那几个文件就从上下文里消失了。重读它们的开头，
// 让下一轮至少还知道「我在改什么」——细节让它自己用 file_read 带 offset 去拿。
//
// 这是 Claude Code 的做法：压缩之后重读最近动过的几个文件。PI 的压缩结果里已经带着
// readFiles / modifiedFiles，所以取这份清单几乎不花钱。
import { readFile } from 'node:fs/promises';

/** 最多重读几个文件。再多就不是「工作面」，是「整个仓库」。 */
export const RECALL_FILES = 3;
/** 每个文件读多少行。一行大约 40–50 字符，120 行够看清开头和签名。 */
export const RECALL_LINES = 120;
/** 这一段整体占多少字符。它每轮都会跟着 system 一起发出去，不能太大。 */
export const RECALL_CHARS = 24_000;

/**
 * 从读写过的文件里挑最近的几个。
 *
 * 传入顺序是「先改过的、后读过的」，倒着取就是最近接触的优先；改过的排在只读过的前面，
 * 因为它更可能是当前的工作面。
 */
export function pickWorkingSet(files, maxFiles = RECALL_FILES) {
  if (!Array.isArray(files)) return [];
  const picked = [];
  for (const path of [...files].reverse()) {
    if (typeof path !== 'string' || !path) continue;
    if (picked.includes(path)) continue;
    picked.push(path);
    if (picked.length >= maxFiles) break;
  }
  return picked.reverse();
}

/**
 * 拼出一段可以贴在 system 后面的说明。读不到的文件直接跳过，不报错——
 * 文件可能已经被删了或者改了名，那不该拦住这一轮。
 */
export async function workingSetNote(files, { read = path => readFile(path, 'utf8'), maxFiles = RECALL_FILES, maxLines = RECALL_LINES, maxChars = RECALL_CHARS } = {}) {
  const picked = pickWorkingSet(files, maxFiles);
  if (!picked.length) return '';
  const sections = [];
  let used = 0;
  for (const path of picked) {
    let text;
    try {
      text = await read(path);
    } catch {
      continue;
    }
    if (typeof text !== 'string' || !text) continue;
    const lines = text.split('\n');
    const shown = lines.slice(0, maxLines);
    const body = shown.map((line, index) => `${index + 1}|${line}`).join('\n');
    const heading = `### ${path}（共 ${lines.length} 行，这次显示 1–${shown.length} 行）`;
    const block = `${heading}\n${body}`;
    if (used + block.length > maxChars) {
      const room = maxChars - used;
      if (room < 400) break;
      sections.push(`${block.slice(0, room)}\n…（字符预算用完了，剩下的用 file_read 带 offset 继续）`);
      used = maxChars;
      break;
    }
    sections.push(block);
    used += block.length;
  }
  if (!sections.length) return '';
  return `\n\n## 压缩前正在看的文件（已自动重读开头）\n`
    + `以下是压缩时被摘要掉、但刚才还在改的文件。要后面的内容就用 file_read 带 offset 读，别凭摘要猜。\n\n`
    + sections.join('\n\n');
}
