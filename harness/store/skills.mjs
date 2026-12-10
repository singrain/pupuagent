import { readFile, writeFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';

/// 用户装的 Skill。
///
/// 一个 skill = `<root>/skills/<id>/` 下的一个目录，里面至少有 SKILL.md，
/// 可能还有 scripts/、references/。**不建注册表**：目录在就是装了，删了就是没装。
/// 少一份需要同步的状态，就少一处会不一致的地方。
///
/// 开关状态不在这里——那在 abilities.json 的 disabled 里，id 是 `skill:<id>`。

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_BYTES = 2 * 1024 * 1024;

/// frontmatter 只认 name 和 description。多行值（`description: >`）也接住，
/// 因为社区 skill 里这两种写法都常见。
export function parseFrontmatter(text) {
  const raw = String(text ?? '');
  if (!raw.startsWith('---')) return { meta: {}, body: raw };
  const end = raw.indexOf('\n---', 3);
  if (end < 0) return { meta: {}, body: raw };
  const header = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\r?\n/, '');

  const meta = {};
  const lines = header.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    let value = rawValue.trim();
    // 折叠块：`description: >` 或 `|`，值在后面的缩进行里。
    if (value === '>' || value === '|' || value === '>-' || value === '|-') {
      const parts = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) {
        i += 1;
        parts.push(lines[i].trim());
      }
      value = parts.join(' ');
    }
    value = value.replace(/^["']|["']$/g, '').trim();
    if (value) meta[key] = value;
  }
  return { meta, body };
}

async function exists(path) {
  try { await stat(path); return true; } catch { return false; }
}

export class Skills {
  constructor(root) {
    this.root = root;
    this.dir = join(root, 'skills');
  }

  async init() {
    await mkdir(this.dir, { recursive: true });
    return this;
  }

  dirOf(id) {
    if (!ID_PATTERN.test(String(id ?? ''))) throw new Error('SKILL_BAD_ID');
    return join(this.dir, id);
  }

  /// 已装的 skill。读不到 SKILL.md 的目录跳过——那不是我们装的。
  async list() {
    let entries;
    try {
      entries = await readdir(this.dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const items = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue;
      const file = join(this.dir, entry.name, 'SKILL.md');
      let text;
      try { text = await readFile(file, 'utf8'); } catch { continue; }
      const { meta } = parseFrontmatter(text);
      let installedAt = null;
      try { installedAt = (await stat(file)).mtime.toISOString(); } catch { /* 读不到就算了 */ }
      items.push({
        id: entry.name,
        title: meta.name || entry.name,
        description: meta.description || '',
        installedAt,
      });
    }
    items.sort((a, b) => a.id.localeCompare(b.id));
    return items;
  }

  /// 装。文件已经在内存里（下载和校验都在 skills-registry 做过了），
  /// 这里只负责落盘：路径校验、大小校验、写。
  async install({ id, files }) {
    const dir = this.dirOf(id);
    if (!Array.isArray(files) || !files.length) throw new Error('SKILL_EMPTY');
    if (!files.some(file => file.path === 'SKILL.md')) throw new Error('SKILL_NO_ENTRY');

    let total = 0;
    for (const file of files) {
      const relative = String(file.path ?? '');
      // 拒绝绝对路径和 ..，否则一个恶意的 skill 能写到目录外面去。
      if (!relative || relative.startsWith('/') || relative.split('/').includes('..')) {
        throw new Error('SKILL_BAD_PATH');
      }
      const bytes = Buffer.byteLength(String(file.text ?? ''), 'utf8');
      total += bytes;
      if (total > MAX_BYTES) throw new Error('SKILL_TOO_LARGE');
    }

    await mkdir(dir, { recursive: true });
    for (const file of files) {
      const target = join(dir, file.path);
      // 二次确认：拼出来的路径必须还在这个 skill 目录里。
      if (!target.startsWith(`${dir}/`)) throw new Error('SKILL_BAD_PATH');
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, String(file.text ?? ''), 'utf8');
    }
    return { id, files: files.length };
  }

  async remove(id) {
    const dir = this.dirOf(id);
    if (!(await exists(dir))) throw new Error('SKILL_NOT_FOUND');
    await rm(dir, { recursive: true, force: true });
  }

  /// 读正文。占位符在这里替换——外部 skill 里写的是 `${CLAUDE_SKILL_DIR}`，
  /// 不换掉的话里面的脚本路径全是死的，装进来也跑不通。
  async read(id) {
    const dir = this.dirOf(id);
    let text;
    try {
      text = await readFile(join(dir, 'SKILL.md'), 'utf8');
    } catch {
      throw new Error('SKILL_NOT_FOUND');
    }
    const { meta, body } = parseFrontmatter(text);
    return {
      id,
      title: meta.name || id,
      description: meta.description || '',
      dir,
      body: body
        .replaceAll('${CLAUDE_SKILL_DIR}', dir)
        .replaceAll('${PUPU_SKILL_DIR}', dir),
    };
  }

  /// 有哪些文件。装之前给用户看，装之后可以再查。
  async files(id) {
    const dir = this.dirOf(id);
    const out = [];
    const walk = async (current, prefix) => {
      let entries;
      try { entries = await readdir(current, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) { await walk(join(current, entry.name), relative); continue; }
        let bytes = 0;
        try { bytes = (await stat(join(current, entry.name))).size; } catch { /* 忽略 */ }
        out.push({
          path: relative,
          bytes,
          script: /\.(py|sh|bash|js|mjs|cjs|ts|rb|pl|ps1)$/i.test(relative),
        });
      }
    };
    await walk(dir, '');
    out.sort((a, b) => a.path.localeCompare(b.path));
    return out;
  }
}
