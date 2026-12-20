import { portableRelativePath } from './host-path.mjs';
import { constants, open, lstat, readFile, mkdir, stat, readdir } from 'node:fs/promises';
import { writeJson } from '../store.mjs';
import { join, basename, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

/// Spaces registry.
///
/// A space is a local directory with index.html. The registry stores path and display
/// info only, never moves files — edits in the editor show up as-is.
///
/// Lives in the harness, not Dart: the agent must import spaces too, and one write
/// path is safer than two implementations.
const ENTRY = 'index.html';
// The space's own manifest. Only the refresh field is read: a config file must not turn
// a plain page into something that writes files.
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
    await writeJson(this.file, { version: 1, items: this.items });
  }

  /// Whether the entry file exists; importing without it would open a blank page.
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

  /// Guess a title: the page title first, else the directory name.
  async _guessTitle(dir) {
    try {
      const html = await readFile(join(dir, ENTRY), 'utf8');
      const match = html.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
      const title = match?.[1]?.trim();
      if (title) return title;
    } catch { /* fall back to the directory name */ }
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
      // Small sidebar icon; empty uses the default grid.
      icon: '',
      // Fingerprint when the user last looked. Empty means never opened — not "updated".
      seenFingerprint: '',
    };
    this.items.push(entry);
    await this._persist();
    return { ok: true, item: entry };
  }

  /// Compute a directory's content fingerprint.
  ///
  /// Path + size + mtime, not content: a space may hold hundreds of MB of images. Change
  /// those three and the content almost certainly changed; keeping size and mtime fixed
  /// takes deliberate effort.
  ///
  /// Skip hidden files: editors write `.index.html.swp`-style temp files that would
  /// blink the dot twice for one save.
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
      // Sort by name: readdir order is not stable; without it one directory gives two hashes.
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
        ...(this.files && { fingerprint:current }),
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
      // Pinned first; within a group by last opened, else creation time.
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      const left = a.lastOpenedAt || a.createdAt || '';
      const right = b.lastOpenedAt || b.createdAt || '';
      return right.localeCompare(left);
    });
  }

  async list() {
    const ordered = this.ordered();
    // The refresh script is read live from the space's pupu.json, not cached:
    // editing the config should take effect at once.
    return Promise.all(ordered.map(async item => {
      const manifest = await this.manifest(item.path);
      // Show the dot only when content really changed: compare with what the user saw.
      // Never seen (seenFingerprint empty) shows nothing.
      const current = await this.fingerprint(item.path);
      const updated = Boolean(item.seenFingerprint) && current !== item.seenFingerprint;
      return {
        ...item,
        pinned: item.pinned === true,
        refresh: manifest?.refresh || item.refresh || '',
        // Task whitelist the page may trigger, from this space's own manifest.
        tasks: manifest?.tasks || [],
        updated,
      };
    }));
  }

  /// Read the manifest in a space directory; missing or malformed counts as none —
  /// a space without a manifest is perfectly valid.
  async manifest(dir) {
    try {
      if (this.files) await this.files.guard(join(dir, MANIFEST));
      const raw = await readFile(join(dir, MANIFEST), 'utf8');
      const parsed = JSON.parse(raw);
      const refresh = typeof parsed?.refresh === 'string' ? parsed.refresh.trim() : '';
      // Same rule as setRefresh: relative paths inside the directory only.
      if (refresh && (!portableRelativePath(refresh) || refresh.includes('..'))) return { refresh: '', tasks: [] };
      // A space may declare which scheduled tasks it can trigger; undeclared is empty —
      // the list and the authorization both live here.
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

  async updateDisplay(item, { title, pinned, icon }) {
    const previous = {title:item.title, pinned:item.pinned, icon:item.icon};
    Object.assign(item, {title,pinned,icon});
    try { await this._persist(); }
    catch (error) { Object.assign(item,previous); throw error; }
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

  /// Remove from the list only, never the directory.
  async remove(id) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    this.items = this.items.filter(entry => entry.id !== id);
    await this._persist();
    return { ok: true, removed: item };
  }

  /// Change the sidebar icon: store an id only; unknown ids fall back to default on the client.
  async setIcon(id, value) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    item.icon = String(value || '').trim().slice(0, 40);
    await this._persist();
    return { ok: true, item };
  }

  /// Pinning only moves it: no identity change, no directory effect.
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
    // Open counts as seen: store the current fingerprint.
    item.seenFingerprint = await this.fingerprint(item.path);
    await this._persist();
    return { ok: true, item };
  }

  /// Refresh script convention: pupu.json declares refresh, a script inside the space dir.
  /// Only the relative path is stored; execution is the caller's job (needs command approval).
  async setRefresh(id, script) {
    const item = this.find(id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    const value = String(script || '').trim();
    if (value && (!portableRelativePath(value) || value.includes('..'))) {
      return { ok: false, error: 'BAD_PATH', detail: '只接受空间目录内的相对路径' };
    }
    item.refresh = value;
    await this._persist();
    return { ok: true, item };
  }
}
