import { open } from 'node:fs/promises';

/// Whether a session has something new to look at.
///
/// Not by reply count: a task goes dozens of rounds; this answers yes/no only.
/// One item takes one slot; written since you last looked = unread.
///
/// The user's own words don't count.
///
/// Read backwards from the end of the file: the last assistant message answers
/// when the last reply was. It used to readFile + parse a 100MB session on every
/// inventory scan, which froze session switching.
/// Unreadable lines are skipped; unknown counts as none.
const CHUNK = 64 * 1024;
/// No assistant message in the trailing window counts as no unread.
/// A real last reply never sits that far from the end.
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
      // The head may be mid-line: keep it for the next chunk.
      const text = (buffer.toString('utf8') + carry);
      const lines = text.split('\n');
      carry = position > 0 ? lines.shift() ?? '' : '';
      // Newest last: stop at the first hit.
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
        // Inner message.timestamp is ms, outer timestamp is ISO: support both.
        const raw = entry.message.timestamp ?? entry.timestamp;
        const at = typeof raw === 'number' ? raw : Date.parse(raw ?? '');
        // The last reply is the session's latest activity: newer than seenAt = unread.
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
