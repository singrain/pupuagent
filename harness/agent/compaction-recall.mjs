// Compaction turns bodies into a summary, so the files being edited vanish from context.
// Re-read their heads so the next turn knows what it was doing; details via file_read offset.
//
// Like Claude Code: PI's compaction result carries readFiles/modifiedFiles, so this list is
// nearly free.
import { readFile } from 'node:fs/promises';

/** Max files to re-read: more is the whole repo, not a working set. */
export const RECALL_FILES = 3;
/** Lines per file: ~40-50 chars a line, 120 lines covers the head and signatures. */
export const RECALL_LINES = 120;
/** Total chars for this block: it ships with the system prompt every turn. */
export const RECALL_CHARS = 24_000;

/**
 * Pick the most recent of the files touched.
 *
 * Input is oldest-first, so read backwards; modified beats merely read.
 * Unreadable files are skipped — deleted or renamed must not block the turn.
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
 * Build a note to append to the system prompt. Skip unreadable files, no error —
 * deleted or renamed must not block the turn.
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
