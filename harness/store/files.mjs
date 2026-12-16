import { jsonToolResult } from '../tool-result.mjs';
import { access, lstat, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { createReadToolDefinition, createWriteToolDefinition, createEditToolDefinition, createLsToolDefinition } from '@earendil-works/pi-coding-agent';
const inside = (path, root) => path === root || path.startsWith(`${root}${sep}`);
// The SDK hard-codes 2000 lines / 50KB per read; here 1500 lines means two or three
// reads. Relax one step and include total lines so the model knows what remains.
const READ_MAX_LINES = 3_000;
const READ_MAX_BYTES = 120_000;
const IMAGE_FILE = /\.(?:jpe?g|png|gif|webp|bmp|heic|heif|tiff?|avif|ico)$/i;
// The read tool asks this before it decides how to hand over a file. Keys are matched against the
// lowercased extension, so the same set of names IMAGE_FILE accepts must be covered here.
const IMAGE_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.heic': 'image/heic', '.heif': 'image/heif',
  '.tif': 'image/tiff', '.tiff': 'image/tiff', '.avif': 'image/avif', '.ico': 'image/x-icon',
};
/// Same whitelist as the image tool: only images inside it can be shown.
export const imageMimeOf = path => IMAGE_MIME[extname(String(path)).toLowerCase()] ?? null;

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
    const guardedRead = async (path, forEdit = false) => {
      const resolved = await this.guard(path);
      // Editing tools stay text-only: there is no meaningful way to apply a text edit to an
      // image, and doing so would corrupt it.
      if (forEdit && IMAGE_FILE.test(resolved)) throw new Error('图片文件不能使用文本编辑工具修改。');
      // The read tool gets the real bytes for an image. It decides for itself whether the model
      // can take one, and turns it into an attachment when it can. Answering with a canned note
      // here meant the user was told pictures were unsupported while the endpoint could see them
      // perfectly well — and no amount of fixing the model declaration downstream could help,
      // because the bytes never left this function.
      const bytes = await this.read(resolved);
      // A text-only model cannot use binary noise and it would waste the context window, so
      // anything that is not an image and contains NUL bytes is still refused here.
      if (!IMAGE_FILE.test(resolved) && bytes.subarray(0, 4096).includes(0)) {
        if (forEdit) throw new Error('二进制文件不能使用文本编辑工具修改。');
        return Buffer.from(`[二进制文件：${resolved}] 这个文件不是文本，读不出内容。请告诉用户读不了。`, 'utf8');
      }
      return bytes;
    };
    const guardedWrite = async (path, content) => this.host ? this.host('fileOp', { op: 'write', path: await this.guard(path, true), content }) : writeFile(await this.guard(path, true), content);
    const sdkRead = createReadToolDefinition(cwd, { operations: {
      readFile: guardedRead,
      access: async path => this.stats(await this.guard(path)),
      // Passing `operations` replaces the whole set rather than merging, so the image sniffer
      // has to be supplied here as well. Without it the read tool treats a picture as UTF-8
      // text and the model receives binary noise instead of an attachment.
      detectImageMimeType: async path => IMAGE_MIME[extname(path).toLowerCase()] ?? null,
    } });
    // Images still go through the SDK (scaling, formats, multimodal check);
    // text uses our own reader since the SDK limit is compiled in.
    const readTool = {
      name: 'read',
      label: '读取文件',
      description: `读取文件内容。文本单次最多 ${READ_MAX_LINES} 行、约 ${Math.round(READ_MAX_BYTES / 1024)}KB；超出时会给出总行数，用 offset 从断点继续。`,
      parameters: Type.Object({
        path: Type.String({ description: '文件路径，相对路径以授权目录为基准' }),
        offset: Type.Optional(Type.Number({ description: '从第几行开始读，1 起' })),
        limit: Type.Optional(Type.Number({ description: `这次最多读多少行，默认 ${READ_MAX_LINES}` })),
      }),
      execute: async (id, args, signal, update, ctx) => {
        const absolute = await this.guard(args.path);
        if (IMAGE_FILE.test(absolute)) return sdkRead.execute(id, args, signal, update, ctx);
        if (signal?.aborted) throw new Error('已停止读取。');
        const bytes = await this.read(absolute);
        if (bytes.subarray(0, 4096).includes(0)) {
          return { content: [{ type: 'text', text: `[二进制文件：${absolute}] 这个文件不是文本，读不出内容。请告诉用户读不了。` }], details: {} };
        }
        const lines = bytes.toString('utf8').split('\n');
        const total = lines.length;
        const start = Math.min(Math.max(1, Math.floor(Number(args.offset) || 1)), total);
        const want = Math.min(Math.max(1, Math.floor(Number(args.limit) || READ_MAX_LINES)), READ_MAX_LINES);
        const end = Math.min(total, start + want - 1);
        const shown = [];
        let used = 0;
        for (let index = start - 1; index < end; index += 1) {
          const line = `${String(index + 1).padStart(5)}|${lines[index]}`;
          if (used + line.length + 1 > READ_MAX_BYTES && shown.length) break;
          shown.push(line);
          used += line.length + 1;
        }
        const lastLine = start + shown.length - 1;
        const shownPath = inside(absolute, cwd) ? relative(cwd, absolute) : absolute;
        const header = `${shownPath}（共 ${total} 行）第 ${start}–${lastLine} 行`;
        const tail = lastLine < total
          ? `\n\n… 还有 ${total - lastLine} 行，用 offset=${lastLine + 1} 继续读，别凭行号猜后面的代码。`
          : '';
        return { content: [{ type: 'text', text: `${header}\n${shown.join('\n')}${tail}` }], details: { total, start, end: lastLine } };
      },
    };
    const definitions = [
      readTool,
      createWriteToolDefinition(cwd, { operations: { writeFile: guardedWrite, mkdir: async path => this.host ? this.host('fileOp', { op: 'mkdir', path: await this.guard(path, true) }) : mkdir(await this.guard(path, true), { recursive: true }) } }),
      createEditToolDefinition(cwd, { operations: { readFile: path => guardedRead(path, true), writeFile: guardedWrite, access: async path => this.stats(await this.guard(path, true)) } }),
      createLsToolDefinition(cwd, { operations: {
        exists: async path => { try { await this.stats(await this.guard(path)); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } },
        stat: async path => this.stats(await this.guard(path)), readdir: async path => (await this.entries(await this.guard(path))).map(item => item.name),
      } }),
    ].map(tool => ({ ...tool, name: `file_${tool.name}`,
      // PI's session cwd is private app storage, not the user's granted workspace.
      // Never let its context silently override the file definitions' cwd.
      execute: (id, args, signal, update, ctx) => tool.execute(id, args, signal, update, { ...ctx, cwd }),
    }));
    definitions.push({ name: 'file_move', label: '移动文件', description: '在已授权文件夹内移动或重命名文件。不覆盖已有目标。',
      parameters: Type.Object({ from: Type.String(), to: Type.String() }),
      execute: async (_id, args) => {
        const from = await this.guard(args.from, true), to = await this.guard(args.to, true);
        try { await this.stats(to); throw new Error('目标已存在，不能覆盖。'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (this.host) await this.host('fileOp', { op: 'move', path: from, to }); else await rename(from, to);
        return { content: [{ type: 'text', text: `已移动到 ${to}` }], details: {} };
      } });
    definitions.push({ name: 'file_search', label: '搜索文件', description: '在已授权目录里按文件名或文字内容搜索，未指定 path 时搜索所有授权目录，最多检查 1000 个条目，跳过符号链接和 node_modules、.git。',
      parameters: Type.Object({ path: Type.Optional(Type.String()), query: Type.String({ minLength: 1 }), content: Type.Optional(Type.Boolean()) }),
      execute: async (_id, args, signal) => {
        const starts = await Promise.all((args.path ? [args.path] : this.roots).map(path => this.guard(path)));
        const queue = [...new Set(starts)], matches = new Set(), visited = new Set(); let checked = 0;
        while (queue.length && checked < 1000 && matches.size < 100) {
          if (signal?.aborted) throw new Error('已停止搜索。');
          const dir = queue.shift();
          if (visited.has(dir)) continue;
          visited.add(dir);
          for (const entry of await this.entries(dir)) {
            if (++checked > 1000 || matches.size >= 100) break;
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
        return jsonToolResult({ matches: [...matches], checked, limited: queue.length > 0 || checked >= 1000 || matches.size >= 100 });
      } });
    return definitions;
  }
}
