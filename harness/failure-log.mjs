import { appendFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

// One failure needs stage, status code, model: enough to tell rate limit, timeout
// or outage. Used to live only in error objects.
const KEEP_DAYS = 7;

const stamp = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// Error messages may carry the user's key (connect failures): scrub before writing.
// No sk- in any file is a hard rule; logs included.
const SECRET = /\b(sk-[A-Za-z0-9_-]{4,}|Bearer\s+[A-Za-z0-9._-]{8,}|AIza[A-Za-z0-9_-]{10,})\b/gi;

const brief = value =>
  String(value?.message || value || '')
    .replace(SECRET, '[redacted]')
    .replace(/\s+/g, ' ')
    .slice(0, 400);

export function failureEntry({ phase, error, config, ...extra } = {}) {
  const status = Number(error?.status || error?.response?.status) || 0;
  return {
    at: new Date().toISOString(),
    phase: phase || 'unknown',
    status,
    code: error?.code || '',
    model: config?.model || '',
    endpoint: config?.endpoint || '',
    message: brief(error),
    ...extra,
  };
}

async function prune(dir, today) {
  const names = await readdir(dir);
  const keep = new Set();
  for (let i = 0; i < KEEP_DAYS; i++) keep.add(`harness-${stamp(new Date(Date.now() - i * 86400000))}.log`);
  keep.add(`harness-${today}.log`);
  await Promise.all(
    names
      .filter(name => /^harness-\d{4}-\d{2}-\d{2}\.log$/.test(name) && !keep.has(name))
      .map(name => unlink(join(dir, name)).catch(() => {})),
  );
}

/// Live diagnostics: what was heard, what the planner wrote, what ran. Local
/// only; secrets scrubbed, text bounded. Same file and retention as failures.
export async function recordLiveLog(root, entry = {}) {
  if (!root) return;
  try {
    const dir = join(root, 'logs');
    await mkdir(dir, { recursive: true });
    const today = stamp();
    const clean = {};
    for (const [key, value] of Object.entries(entry)) {
      if (value === undefined) continue;
      clean[key] = typeof value === 'string'
        ? value.replace(SECRET, '[redacted]').slice(0, 3000)
        : value;
    }
    await appendFile(join(dir, `harness-${today}.log`), `${JSON.stringify({ at: new Date().toISOString(), phase: 'live', ...clean })}\n`);
    await prune(dir, today);
  } catch {
    // Diagnostics never break Live.
  }
}

/// Record one failure; a broken log must not affect the reply — wrap it all.
export async function recordFailure(root, entry) {
  if (!root) return;
  try {
    const dir = join(root, 'logs');
    await mkdir(dir, { recursive: true });
    const today = stamp();
    await appendFile(join(dir, `harness-${today}.log`), `${JSON.stringify(failureEntry(entry))}\n`);
    await prune(dir, today);
  } catch {
    // Writing fails is fine: the user wants the reply, not the log.
  }
}
