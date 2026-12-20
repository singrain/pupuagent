import { readFile, writeFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { insideHostPath, portableRelativePath } from './host-path.mjs';

/// User-installed skills.
///
/// A skill is a directory `<root>/skills/<id>/` with at least SKILL.md, maybe scripts/
/// and references/. **No registry**: the directory is the state — one less thing to sync.
///
/// Switches live in abilities.json disabled as `skill:<id>`, not here.

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_BYTES = 2 * 1024 * 1024;

/// Frontmatter reads name and description only; folded values (`description: >`) too —
/// both styles are common in community skills.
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
    // Folded block: `description: >` or `|`, value in the following indented lines.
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

  /// Installed skills. Directories whose SKILL.md cannot be read are skipped.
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
      try { installedAt = (await stat(file)).mtime.toISOString(); } catch { /* unreadable is fine */ }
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

  /// Install: files are already in memory (download and checks happen in skills-registry);
  /// here we only validate paths and sizes, then write.
  async install({ id, files }) {
    const dir = this.dirOf(id);
    if (!Array.isArray(files) || !files.length) throw new Error('SKILL_EMPTY');
    if (!files.some(file => file.path === 'SKILL.md')) throw new Error('SKILL_NO_ENTRY');

    let total = 0;
    for (const file of files) {
      const relative = String(file.path ?? '');
      // Refuse absolute paths and .., or a hostile skill could escape the directory.
      if (!portableRelativePath(relative)) {
        throw new Error('SKILL_BAD_PATH');
      }
      const bytes = Buffer.byteLength(String(file.text ?? ''), 'utf8');
      total += bytes;
      if (total > MAX_BYTES) throw new Error('SKILL_TOO_LARGE');
    }

    await mkdir(dir, { recursive: true });
    for (const file of files) {
      const target = join(dir, file.path);
      // Double-check: the joined path must stay inside this skill's directory.
      if (target === dir || !insideHostPath(resolve(target), resolve(dir))) throw new Error('SKILL_BAD_PATH');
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

  /// Read the body, substituting placeholders — external skills use `${CLAUDE_SKILL_DIR}`;
  /// without it their script paths are dead.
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

  /// Which files exist — shown before install and queryable after.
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
        try { bytes = (await stat(join(current, entry.name))).size; } catch { /* ignore */ }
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
