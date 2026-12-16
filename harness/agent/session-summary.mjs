import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/// Just the bits the session list needs — without reading whole files.
///
/// `SessionManager.list` reads every session from first line to last: besides title
/// and time it builds a full-text search string nobody uses. The cost is real —
/// with a 100MB main session every list refresh re-read and re-parsed every line,
/// several times per session switch. That's where the stalls came from.
///
/// Reads two slices only: the first lines for header and title, the tail for the
/// last activity time. A rename (`session_info`) outside both falls back to the
/// opening header; no full scan.
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 256 * 1024;

/// Parse one line into an entry; malformed lines are skipped, never thrown.
const parseLine = line => {
  if (!line.startsWith('{')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/// A message's activity time: the inner timestamp is ms, the outer one an ISO string.
const activityOf = entry => {
  const raw = entry?.message?.timestamp ?? entry?.timestamp;
  const at = typeof raw === 'number' ? raw : Date.parse(raw ?? '');
  return Number.isFinite(at) ? at : null;
};

/// Pick the title and last activity time out of a chunk, writing into result.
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
    // Renames are `session_info` entries: later reads keep overwriting — the tail is newer than the head.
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
    // Unnamed sessions take the first user message as title — it's in the head slice.
    if (!result.firstMessage && entry.message?.role === 'user') {
      const textContent = textOf(entry.message);
      if (textContent) result.firstMessage = textContent;
    }
  }
};

/// Text of one message, same as SessionManager: strings as-is, block arrays take text blocks only.
const textOf = message => {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text').map(block => block.text).join('\n');
};

/// List info for one session; null when unreadable so the caller skips it — same as before.
export async function sessionSummary(filePath) {
  let stats;
  try {
    stats = await stat(filePath);
  } catch {
    return null;
  }
  const result = { path: filePath, header: null, name: undefined, messageCount: 0, lastActivity: null, firstMessage: '' };

  // Head slice: header, title, and the whole content of short sessions.
  try {
    const head = await readRange(filePath, 0, Math.min(HEAD_BYTES, stats.size));
    scanChunk(head, result, { earliest: false });
  } catch {
    return null;
  }
  if (!result.header) return null;

  // Long files also read the tail: last activity time lives there.
  // Short files were already read in full.
  if (stats.size > HEAD_BYTES) {
    const from = Math.max(0, stats.size - TAIL_BYTES);
    try {
      const tail = await readRange(filePath, from, stats.size - from);
      // The slice may start mid-line; drop the incomplete first line.
      const text = from > 0 ? tail.slice(tail.indexOf('\n') + 1) : tail;
      scanChunk(text, result, { earliest: false });
    } catch {
      // An unreadable tail is fine: the head result stands, maybe with an older time.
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
    // The full-text search string has no caller, so it is no longer built. Anything
    // depending on it breaks loudly — better than quietly reading 100MB for it.
    firstMessage: result.firstMessage || '(no messages)',
  };
}

/// Read a slice of a file. Offset and length are bytes.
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

/// Scan a sessions directory and return list info, newest first as before.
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
