// Explicit attachment clearing: reclaim the bytes of image blocks inside a stored session
// file, keeping the conversation structure intact.
//
// Why a separate module: session files are owned by the SDK's SessionManager, so this is a
// rewrite done outside it and the failure surface has to be provable offline — placeholder
// instead of deletion, atomic replace with the original preserved on failure, idempotent,
// and a clear report of what was actually reclaimed. The file system is injectable so the
// regressions never touch real sessions.

import { chmod, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';

const defaultFs = { chmod, readFile, rename, stat, unlink, writeFile };

/** A human-readable stand-in for a block whose bytes were removed. */
export function placeholderFor(block) {
  const mime = block?.source?.media_type || block?.mimeType || 'image';
  const bytes = typeof block?.source?.data === 'string' ? block.source.data.length : 0;
  const size = bytes > 0 ? `（约 ${Math.round(bytes * 0.75 / 1024)} KB）` : '';
  return `[已清除的附件：${mime}${size}]`;
}

/** Replaces image blocks anywhere in a value, counting what was removed. */
function scrub(value, state) {
  if (Array.isArray(value)) return value.map(item => scrub(item, state));
  if (value && typeof value === 'object') {
    // Narrowed to the real attachment payload: type image AND a base64 data string. A bare
    // {type:'image'} somewhere else in the session structure is not ours to rewrite.
    if (value.type === 'image' && typeof value.data === 'string' && value.data.length > 0) {
      state.cleared += 1;
      return { type: 'text', text: placeholderFor(value) };
    }
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = scrub(item, state);
    return out;
  }
  return value;
}

function scrubLine(line, state) {
  const trimmed = line.trim();
  if (!trimmed) return line;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Not JSON: left exactly as it was, and recorded. A line we could not read might be holding
    // attachment bytes we therefore cannot reclaim, so the result must not claim a full clear.
    state.unreadable += 1;
    return line;
  }
  return JSON.stringify(scrub(parsed, state));
}

/**
 * Clears image bytes from one stored session file.
 *
 * Returns what actually happened: how many blocks were replaced, how many bytes the file
 * shrank by, and whether it was a no-op (already clear, so the file is left byte-identical).
 * On any failure the original file is untouched — the temp file is removed and the error is
 * rethrown, because a half-rewritten transcript is worse than an uncleared one.
 */
export async function clearAttachmentsInFile({ file, fs = defaultFs }) {
  const original = await fs.readFile(file, 'utf8');
  const state = { cleared: 0, unreadable: 0 };
  const rewritten = original.split('\n').map(line => scrubLine(line, state)).join('\n');

  if (state.cleared === 0) {
    return { cleared: 0, reclaimedBytes: 0, unchanged: true, partial: state.unreadable > 0, unreadable: state.unreadable };   // idempotent no-op
  }

  const temp = `${file}.clear-${process.pid}-${Date.now()}`;
  try {
    await fs.writeFile(temp, rewritten, 'utf8');
    // Keep the original file's permissions: a fresh temp file is created with the default mode,
    // which would quietly widen a 0600 session file to 0644.
    if (fs.stat && fs.chmod) {
      const mode = (await fs.stat(file)).mode & 0o777;
      await fs.chmod(temp, mode);
    }
    await fs.rename(temp, file);            // atomic within the same directory
  } catch (error) {
    await fs.unlink(temp).catch(() => {});  // the original was never touched
    throw error;
  }
  const reclaimedBytes = Buffer.byteLength(original, 'utf8') - Buffer.byteLength(rewritten, 'utf8');
  return {
    cleared: state.cleared,
    reclaimedBytes,
    unchanged: false,
    // Honest reporting: lines we could not read may still hold attachment bytes.
    partial: state.unreadable > 0,
    unreadable: state.unreadable,
  };
}
