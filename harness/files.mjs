import { access, lstat, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { createReadToolDefinition, createWriteToolDefinition, createEditToolDefinition, createLsToolDefinition } from '@earendil-works/pi-coding-agent';
const inside = (path, root) => path === root || path.startsWith(`${root}${sep}`);
const IMAGE_FILE = /\.(?:jpe?g|png|gif|webp|bmp|heic|heif|tiff?|avif|ico)$/i;
const MAX_MATCHES = 100;
const MAX_RESULTS_CEILING = 500;
const MAX_SCAN = 1000;

export class FileAccess {
  constructor(protectedRoot, host) { this.protectedRoot = resolve(protectedRoot); this.roots = []; this.host = host; }
  async setRoots(roots) {
    this.roots = [...new Set(this.host ? roots : await Promise.all(roots.map(path => realpath(path))))];
  }
  async guard(path, writing = false) {
    const absolute = isAbsolute(path) ? resolve(path) : resolve(this.roots[0] || this.protectedRoot, path);
    if (this.host) return this.host('fileOp', { op: 'check', path: absolute, writing });
    let existing = absolute;
    while (true) {
      try { await lstat(existing); break; }
      catch (error) { if (error.code !== 'ENOENT' || dirname(existing) === existing) throw error; existing = dirname(existing); }
    }
    const canonical = resolve(await realpath(existing), relative(existing, absolute));
    if (inside(canonical, this.protectedRoot) || !this.roots.some(root => inside(canonical, root))) {
      throw new Error('这个路径还没有授权。请让用户通过 Pupu 选择文件夹，不能绕过授权。');
    }
    if (writing && existing === absolute && (await stat(existing)).nlink > 1 && (await stat(existing)).isFile()) {
      throw new Error('这个文件存在多个硬链接，不能直接修改。');
    }
    return canonical;
  }
  async read(path) { return this.host ? Buffer.from(await this.host('fileOp', { op: 'read', path }), 'base64') : readFile(path); }
  async stats(path) {
    if (!this.host) return stat(path);
    const info = await this.host('fileOp', { op: 'stat', path });
    return { ...info, isDirectory: () => info.directory, isFile: () => info.file };
  }
  async entries(path) {
    if (!this.host) return readdir(path, { withFileTypes: true });
    const items = await this.host('fileOp', { op: 'list', path });
    return items.map(item => ({ ...item, isDirectory: () => item.directory, isFile: () => item.file, isSymbolicLink: () => item.symlink }));
  }
  tools() {
    if (!this.roots.length) return [];
    const cwd = this.roots[0];
    const guardedRead = async path => {
      const resolved = await this.guard(path);
      // Never hand image or binary payloads to the model as bytes: it reads text
      // only, so the raw data would burn the context window and stay useless.
      if (IMAGE_FILE.test(resolved)) return Buffer.from(`[图片文件：${resolved}] 当前模型不支持图像输入，看不到图片内容。请直接告诉用户你看不了这张图，不要再尝试读取。`, 'utf8');
      const bytes = await this.read(resolved);
      if (bytes.subarray(0, 4096).includes(0)) return Buffer.from(`[二进制文件：${resolved}] 这个文件不是文本，读不出内容。请告诉用户读不了。`, 'utf8');
      return bytes;
    };
    const guardedWrite = async (path, content) => this.host ? this.host('fileOp', { op: 'write', path: await this.guard(path, true), content }) : writeFile(await this.guard(path, true), content);
    const definitions = [
      createReadToolDefinition(cwd, { operations: { readFile: guardedRead, access: async path => this.stats(await this.guard(path)) } }),
      createWriteToolDefinition(cwd, { operations: { writeFile: guardedWrite, mkdir: async path => this.host ? this.host('fileOp', { op: 'mkdir', path: await this.guard(path, true) }) : mkdir(await this.guard(path, true), { recursive: true }) } }),
      createEditToolDefinition(cwd, { operations: { readFile: guardedRead, writeFile: guardedWrite, access: async path => this.stats(await this.guard(path, true)) } }),
      createLsToolDefinition(cwd, { operations: {
        exists: async path => { try { await this.stats(await this.guard(path)); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } },
        stat: async path => this.stats(await this.guard(path)), readdir: async path => (await this.entries(await this.guard(path))).map(item => item.name),
      } }),
    ].map(tool => ({ ...tool, name: `file_${tool.name}` }));
    definitions.push({ name: 'file_move', label: '移动文件', description: '在已授权文件夹内移动或重命名文件。不覆盖已有目标。',
      parameters: Type.Object({ from: Type.String(), to: Type.String() }),
      execute: async (_id, args) => {
        const from = await this.guard(args.from, true), to = await this.guard(args.to, true);
        try { await this.stats(to); throw new Error('目标已存在，不能覆盖。'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (this.host) await this.host('fileOp', { op: 'move', path: from, to }); else await rename(from, to);
        return { content: [{ type: 'text', text: `已移动到 ${to}` }], details: {} };
      } });
    definitions.push({ name: 'file_search', label: '搜索文件', description: '在已授权目录里按文件名或文字内容搜索，未指定 path 时搜索所有授权目录，最多检查 1000 个条目，跳过符号链接和 node_modules、.git。默认最多返回 100 条命中，可用 maxResults 调整（上限 500）；结果里的 stoppedBecause 说明是否搜完。',
      parameters: Type.Object({ path: Type.Optional(Type.String()), query: Type.String({ minLength: 1 }), content: Type.Optional(Type.Boolean()), maxResults: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_RESULTS_CEILING })) }),
      execute: async (_id, args, signal) => {
        const limit = Math.min(Math.max(Number(args.maxResults) || MAX_MATCHES, 1), MAX_RESULTS_CEILING);
        const starts = await Promise.all((args.path ? [args.path] : this.roots).map(path => this.guard(path)));
        const queue = [...new Set(starts)], matches = new Set(), visited = new Set(); let checked = 0; let reason = null;
        while (queue.length && checked < MAX_SCAN && matches.size < limit) {
          if (signal?.aborted) throw new Error('已停止搜索。');
          const dir = queue.shift();
          if (visited.has(dir)) continue;
          visited.add(dir);
          for (const entry of await this.entries(dir)) {
            if (++checked > MAX_SCAN || matches.size >= limit) { reason = matches.size >= limit ? 'match-limit' : 'scan-limit'; break; }
            if (entry.isSymbolicLink() || ['.git', 'node_modules'].includes(entry.name)) continue;
            const path = await this.guard(join(dir, entry.name));
            if (entry.isDirectory()) queue.push(path);
            else if (entry.isFile()) {
              let found = entry.name.toLowerCase().includes(args.query.toLowerCase());
              if (args.content && (await this.stats(path)).size <= 1024 * 1024) {
                const bytes = await this.read(path);
                if (!bytes.includes(0)) found ||= bytes.toString('utf8').toLowerCase().includes(args.query.toLowerCase());
              }
              if (found) matches.add(path);
            }
          }
        }
        if (!reason && (queue.length || checked >= MAX_SCAN)) reason = 'scan-limit';
        if (!reason && matches.size >= limit) reason = 'match-limit';
        return { content: [{ type: 'text', text: JSON.stringify({ matches: [...matches], checked, limited: reason !== null,
          ...(reason ? { stoppedBecause: reason === 'match-limit' ? `已达到本次命中上限 ${limit}，结果可能不完整` : `已扫描 ${checked} 个条目达到上限，结果可能不完整` } : {}) }) }], details: {} };
      } });
    return definitions;
  }
}
