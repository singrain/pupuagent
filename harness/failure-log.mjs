import { appendFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

// 一次失败只要留下「哪个阶段、什么状态码、哪个模型」这三样，事后就能判断是限流、
// 超时还是服务自己挂了。以前这些信息只活在错误对象里，用户看到「没连上」之后就没了。
const KEEP_DAYS = 7;

const stamp = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// 错误消息里可能带着用户刚输入的密钥（连接失败时最典型），日志落盘前必须洗掉。
// 「任何文件里都不留 sk-」是现有集成测试守的硬规则，日志也不能破例。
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

/// 记一条失败。日志坏了也不能影响这次回答，所以整段兜住。
export async function recordFailure(root, entry) {
  if (!root) return;
  try {
    const dir = join(root, 'logs');
    await mkdir(dir, { recursive: true });
    const today = stamp();
    await appendFile(join(dir, `harness-${today}.log`), `${JSON.stringify(failureEntry(entry))}\n`);
    await prune(dir, today);
  } catch {
    // 写不进去就算了：用户等的是回答，不是日志。
  }
}
