import { constants, open, lstat, readFile, writeFile, mkdir, stat, readdir } from 'node:fs/promises';
import { join, basename, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

/// 空间（Spaces）注册表。
///
/// 一个空间 = 一个本地目录，里面必须有 index.html。注册表只记路径和显示信息，
/// 不搬文件——用户在编辑器里继续改，我们这边看到的就是最新的。
///
/// 为什么放在 harness 而不是 Dart 侧直接读写：Agent 也要能导入空间（用户说
/// 「把之前做的网页迁进来」），两边共用一份写入逻辑比各自实现安全。
const ENTRY = 'index.html';
// 空间自己声明的清单。只认一个字段（refresh），多了不读：
// 我们不想因为一个配置文件就把一个普通网页变成一个会写文件的程序。
const MANIFEST = 'pupu.json';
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
    const target = this.files ? await this.files.guard(dir) : resolve(String(dir || ''));
    if (this.files) {
      const entry = await this.files.guard(join(target, ENTRY));
      if (!(await lstat(entry).catch(() => null))?.isFile()) return {ok:false,error:'NO_ENTRY'};
    }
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
      pinned: false,
      refresh: '',
      // 侧栏上那个小图标。空着就用默认的网格，不必先选一次才能用。
      icon: '',
      // 用户上次看到时的内容指纹。空表示还没打开过，那就不算“有更新”。
      seenFingerprint: '',
    };
    this.items.push(entry);
    await this._persist();
    return { ok: true, item: entry };
  }

  /// 算一个目录的内容指纹。
  ///
  /// 用路径 + 大小 + 修改时间，不读文件内容：空间里的东西可能是几百 MB 的图，
  /// 每次列一遍都读进内存只为了看它变没变，代价太重。这三个字段一变，内容
  /// 几乎一定变了；要改内容却让大小和 mtime 同时保持不变，得刻意去做。
  ///
  /// 跳过隐藏文件：编辑器存盘时会先写 `.index.html.swp` 这类临时文件，
  /// 把它们算进去会让一次保存亮两次红点。
  async fingerprint(dir, metadata) {
    if (this.files && !await this.files.guard(dir).catch(() => null)) return '';
    const parts = [];
    const walk = async (current, prefix) => {
      let entries;
      try {
        entries = await readdir(current, { withFileTypes: true });
      } catch {
        return;
      }
      // 按名字排序：readdir 的顺序不保证稳定，不排的话同一个目录两次算出两个值。
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = join(current, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await walk(full, rel);
          continue;
        }
        if (!entry.isFile()) continue;
        const info = await stat(full).catch(() => null);
        if (!info) continue;
        if (metadata) metadata.modified = Math.max(metadata.modified, info.mtimeMs);
        parts.push(`${rel}:${info.size}:${info.mtimeMs}`);
      }
    };
    await walk(dir, '');
    if (!parts.length) return '';
    return createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 16);
  }

  // The remote view never receives a path, manifest, task command or executable markup.
  async remoteList() {
    return Promise.all(this.ordered().map(async item => {
      const meta = { modified: 0 };
      const directory = await lstat(item.path).catch(() => null);
      const current = directory?.isDirectory() ? await this.fingerprint(item.path, meta) : '';
      return { id: item.id, title: item.title, pinned: !!item.pinned, icon: item.icon,
        updated: !!item.seenFingerprint && current !== item.seenFingerprint,
        updatedAt: meta.modified ? new Date(meta.modified).toISOString() : item.createdAt };
    }));
  }

  async bundle(id) {
    const item = this.items.find(entry => entry.id === id);
    if (!item) throw Error('SPACE_UNAVAILABLE');
    const { spaceBundle } = await import('./space-bundle.mjs');
    if (this.files) await this.files.guard(item.path);
    return spaceBundle(item.path);
  }

  async preview(id) {
    const item = this.items.find(entry => entry.id === id);
    if (this.files && item) await this.files.guard(join(item.path, ENTRY));
    if (!item || !(await lstat(item.path)).isDirectory()) throw Error('SPACE_UNAVAILABLE');
    const file = await open(join(item.path, ENTRY), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1) throw Error('SPACE_UNAVAILABLE');
      // A large self-contained dashboard may still have a visible native view.
      if (info.size > 2 * 1024 * 1024) return { content: [], tooLarge: true };
      const bytes = Buffer.alloc(info.size);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== info.size) throw Error('SPACE_UNAVAILABLE');
      const { parse } = await import('parse5');
      const safe = new Set('article section div p h1 h2 h3 h4 h5 h6 strong b em i small span pre code blockquote ul ol li table thead tbody tr th td br hr'.split(' '));
      const omit = new Set('head script style template iframe frame object embed noscript textarea select button svg canvas video audio'.split(' '));
      let remaining = 6000;
      function project(node, depth) {
        if (depth > 40 || --remaining < 0 || omit.has(node.tagName) ||
            node.attrs?.some(a => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true'))) return [];
        if (node.nodeName === '#text') return [node.value];
        const children = (node.childNodes || []).flatMap(child => project(child, depth + 1));
        return safe.has(node.tagName) ? [{ tag: node.tagName, children }] : children;
      }
      return { content: project(parse(bytes.toString('utf8')), 0) };
    } finally { await file.close(); }
  }

  ordered() {
    return [...this.items].sort((a, b) => {
      // 置顶优先；同一组里按最近打开，没打开过就按创建时间。
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      const left = a.lastOpenedAt || a.createdAt || '';
      const right = b.lastOpenedAt || b.createdAt || '';
      return right.localeCompare(left);
    });
  }

  async list() {
    const ordered = this.ordered();
    // 刷新脚本从空间自己的 pupu.json 现读，不缓存到注册表：
    // 用户改配置文件应该立刻生效，而不是等我们重启一次。
    return Promise.all(ordered.map(async item => {
      const manifest = await this.manifest(item.path);
      // “内容真的变了”才亮红点：拿现在的指纹跟用户上次看过的比。
      // 没看过（seenFingerprint 为空）不亮——刚导入的空间不该先扣一个红点。
      const current = await this.fingerprint(item.path);
      const updated = Boolean(item.seenFingerprint) && current !== item.seenFingerprint;
      return {
        ...item,
        pinned: item.pinned === true,
        refresh: manifest?.refresh || item.refresh || '',
        // 页面能触发的任务白名单，来自这个空间自己的清单。
        tasks: manifest?.tasks || [],
        updated,
      };
    }));
  }

  /// 读空间目录里的清单。读不到或格式不对就当没有，不报错——
  /// 没有清单的空间是完全合法的，只是没有刷新按钮。
  async manifest(dir) {
    try {
      if (this.files) await this.files.guard(join(dir, MANIFEST));
      const raw = await readFile(join(dir, MANIFEST), 'utf8');
      const parsed = JSON.parse(raw);
      const refresh = typeof parsed?.refresh === 'string' ? parsed.refresh.trim() : '';
      // 和 setRefresh 同一条规矩：只收目录内的相对路径。
      if (refresh.startsWith('/') || refresh.includes('..')) return { refresh: '', tasks: [] };
      // 空间可以声明它能触发哪些定时任务。不声明就是空——页面不能凭空
      // 拿到一个任务 id 就能跑，列表在这里，授权也在这里。
      const tasks = Array.isArray(parsed?.tasks)
        ? parsed.tasks.filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id))
        : [];
      return { refresh, tasks };
    } catch {
      return null;
    }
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

  /// 改侧栏图标。只存一个 id，不认识的值由前端落回默认，
  /// 这样以后增删图标不会把老数据卡成“存了个不存在的东西”。
  async setIcon(id, value) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    item.icon = String(value || '').trim().slice(0, 40);
    await this._persist();
    return { ok: true, item };
  }

  /// 置顶只管位置，不改任何身份，也不影响目录。
  async setPinned(id, pinned) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    item.pinned = pinned === true;
    await this._persist();
    return { ok: true, item };
  }

  async touch(id) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    item.lastOpenedAt = new Date().toISOString();
    // 打开就算看过了：把此刻的指纹记下来，下次对比从此开始。
    item.seenFingerprint = await this.fingerprint(item.path);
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
