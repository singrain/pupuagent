import { readFile, writeFile, mkdir, stat, readdir } from 'node:fs/promises';
import { join, basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

/// 空间（Spaces）注册表。
///
/// 一个空间 = 一个本地目录，里面必须有 index.html。注册表只记路径和显示信息，
/// 不搬文件——用户在编辑器里继续改，我们这边看到的就是最新的。
///
/// 为什么放在 harness 而不是 Dart 侧直接读写：Agent 也要能导入空间（用户说
/// 「把之前做的网页迁进来」），两边共用一份写入逻辑比各自实现安全。
const ENTRY = 'index.html';
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function exists(path) {
  try { await stat(path); return true; } catch { return false; }
}

export class Spaces {
  constructor(root) {
    this.root = root;
    this.file = join(root, 'spaces.json');
    this.items = [];
    this.loaded = false;
  }

  async init() {
    if (this.loaded) return this;
    await mkdir(this.root, { recursive: true });
    try {
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      this.items = Array.isArray(parsed?.items) ? parsed.items.filter(item => item && typeof item === 'object') : [];
    } catch {
      this.items = [];
    }
    this.loaded = true;
    return this;
  }

  async _persist() {
    await writeFile(this.file, JSON.stringify({ version: 1, items: this.items }, null, 2), 'utf8');
  }

  /// 目录里有没有入口文件。没有就别让人导入——点开必然白屏。
  async validate(dir) {
    const target = resolve(String(dir || ''));
    if (!await exists(target)) return { ok: false, error: 'NOT_FOUND', detail: '这个目录不存在' };
    const info = await stat(target).catch(() => null);
    if (!info?.isDirectory()) return { ok: false, error: 'NOT_DIR', detail: '要选一个目录' };
    if (!await exists(join(target, ENTRY))) {
      return { ok: false, error: 'NO_ENTRY', detail: `目录里没有 ${ENTRY}` };
    }
    const already = this.items.find(item => item.path === target);
    if (already) return { ok: false, error: 'DUPLICATE', detail: '这个目录已经在空间里了', id: already.id };
    return { ok: true, path: target };
  }

  /// 猜个标题：优先读页面 title，读不到就用目录名。
  async _guessTitle(dir) {
    try {
      const html = await readFile(join(dir, ENTRY), 'utf8');
      const match = html.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
      const title = match?.[1]?.trim();
      if (title) return title;
    } catch { /* 读不到就用目录名 */ }
    return basename(dir);
  }

  async add({ path, title } = {}) {
    const check = await this.validate(path);
    if (!check.ok) return check;
    const dir = check.path;
    const entry = {
      id: randomUUID(),
      title: String(title || '').trim() || await this._guessTitle(dir),
      path: dir,
      createdAt: new Date().toISOString(),
      lastOpenedAt: null,
      refresh: '',
    };
    this.items.push(entry);
    await this._persist();
    return { ok: true, item: entry };
  }

  async list() {
    return [...this.items].sort((a, b) => {
      const left = a.lastOpenedAt || a.createdAt || '';
      const right = b.lastOpenedAt || b.createdAt || '';
      return right.localeCompare(left);
    });
  }

  find(id) {
    if (!ID_PATTERN.test(String(id || ''))) return null;
    return this.items.find(item => item.id === id) || null;
  }

  async rename(id, title) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    const next = String(title || '').trim();
    if (!next) return { ok: false, error: 'EMPTY_TITLE' };
    item.title = next.slice(0, 80);
    await this._persist();
    return { ok: true, item };
  }

  /// 只从列表移除，不动目录。用户的东西不该被我们删。
  async remove(id) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    this.items = this.items.filter(entry => entry.id !== id);
    await this._persist();
    return { ok: true, removed: item };
  }

  async touch(id) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    item.lastOpenedAt = new Date().toISOString();
    await this._persist();
    return { ok: true, item };
  }

  /// 刷新脚本的约定：pupu.json 里声明 refresh，指向空间目录内的脚本。
  /// 这里只存相对路径，执行交给上层（要过命令授权）。
  async setRefresh(id, script) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    const value = String(script || '').trim();
    if (value && (value.startsWith('/') || value.includes('..'))) {
      return { ok: false, error: 'BAD_PATH', detail: '只接受空间目录内的相对路径' };
    }
    item.refresh = value;
    await this._persist();
    return { ok: true, item };
  }
}
