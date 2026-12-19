import { access, lstat, mkdir, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FileAccess } from './files.mjs';
import { readJson, writeJson } from '../store.mjs';

const inside = (path, root) => path === root || path.startsWith(root + sep);
const overlaps = (a, b) => inside(a, b) || inside(b, a);
const invalid = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
const identity = info => String(info.dev) + ':' + String(info.ino);

export class LinuxFiles extends FileAccess {
  async init(directory, parents = '') {
    const data = this.data = await realpath(this.protectedRoot);
    const workspace = directory || join(data, 'workspace');
    if (!isAbsolute(workspace)) throw Error('WORKSPACE_ABSOLUTE_REQUIRED');
    if (!directory) await mkdir(workspace, { recursive:true, mode:0o700 });
    const root = await realpath(workspace);
    if (root === '/' || root === data || data.startsWith(root + sep) ||
        (root.startsWith(data + sep) && root !== join(data,'workspace')) ||
        !directory && root !== join(data,'workspace') || !(await lstat(root)).isDirectory()) {
      throw Error('WORKSPACE_INVALID');
    }
    this.workspace = root;
    this.roots = [root];
    this.parents = [];
    this.identities = new Map([[root, identity(await lstat(root))]]);
    this.path = join(data, 'linux-folders.json');
    this.projects = join(data, 'projects');
    await mkdir(this.projects, { recursive:true, mode:0o700 });
    if (await realpath(this.projects) !== this.projects) throw Error('WORKSPACE_INVALID');
    for (const path of parents.split(':').filter(Boolean)) {
      if (!isAbsolute(path) || invalid.test(path)) throw Error('WORKSPACE_INVALID');
      const parent = await realpath(path);
      if (parent === '/' || overlaps(parent, data) || overlaps(parent, root) ||
          !(await lstat(parent)).isDirectory()) throw Error('WORKSPACE_INVALID');
      this.parents.push(parent);
    }
    const saved = await readJson(this.path, []);
    for (const grant of saved) {
      try { await this.add(grant.path, grant.identity); } catch { /* A missing or replaced mount loses access. */ }
    }
    return this;
  }

  rootFor(path) {
    const root = this.roots.find(item => inside(path, item));
    if (!root) throw Error('路径在 Linux 工作目录之外。');
    return root;
  }

  tools() {
    return super.tools().map(tool => {
      if (tool.name !== 'file_move') return tool;
      return { ...tool, execute:async (id, args, ...rest) => {
        const source = await this.guard(args.from, true);
        const target = await this.guard(args.to, true);
        if (this.roots.includes(source) || this.rootFor(source) !== this.rootFor(target)) throw Error('WORKSPACE_INVALID');
        return tool.execute(id, args, ...rest);
      } };
    });
  }

  async add(input, previous) {
    if (typeof input !== 'string' || !input.trim() || invalid.test(input) || input.length > 1024) throw Error('WORKSPACE_INVALID');
    const local = !isAbsolute(input);
    if (local && (input.includes('/') || ['.', '..'].includes(input))) throw Error('WORKSPACE_INVALID');
    const path = local ? join(this.projects, input) : resolve(input);
    const parent = [this.projects, ...this.parents].find(p => path !== p && inside(path, p));
    if (!parent || this.roots.some(root => overlaps(path, root)) || this.roots.length >= 32 ||
        await realpath(parent) !== parent) throw Error('WORKSPACE_INVALID');
    if (local && !previous) await mkdir(path, { mode:0o700, recursive:true });
    const info = await lstat(path);
    const id = identity(info);
    if (!info.isDirectory() || await realpath(path) !== path || previous && id !== previous) throw Error('WORKSPACE_INVALID');
    await access(path, constants.R_OK | constants.W_OK | constants.X_OK);
    this.identities.set(path, id);
    this.roots.push(path);
    return path;
  }

  async change(action, path, authorized) {
    if (!authorized()) throw Error('ADMIN_REQUIRED');
    const before = [...this.roots];
    const ids = new Map(this.identities);
    try {
      if (action === 'add') path = await this.add(path);
      else if (action === 'remove' && this.roots.indexOf(path) > 0) {
        this.roots = this.roots.filter(root => root !== path);
        this.identities.delete(path);
      } else throw Error('WORKSPACE_INVALID');
      if (!authorized()) throw Error('ADMIN_REQUIRED');
      await writeJson(this.path, this.roots.slice(1).map(path => ({ path, identity:this.identities.get(path) })));
      return path;
    } catch (error) {
      this.roots = before;
      this.identities = ids;
      throw error;
    }
  }

  async guard(path, writing = false) {
    const absolute = resolve(this.workspace, path);
    const root = this.rootFor(absolute);
    if (await realpath(root) !== root) throw Error('WORKSPACE_INVALID');
    let cursor = root;
    const parts = relative(root, absolute).split(sep).filter(Boolean);
    for (let i = 0; i <= parts.length; i++) {
      if (i) cursor = join(cursor, parts[i-1]);
      let info;
      try { info = await lstat(cursor); }
      catch (e) { if (i && e.code === 'ENOENT') break; throw e; }
      if (!i && this.identities.get(root) !== identity(info)) throw Error('WORKSPACE_INVALID');
      if (info.isDirectory()) continue;
      if (i === 0 || !info.isFile() || info.nlink !== 1) throw Error('不支持链接或特殊文件。');
      if (!writing && info.size > 32 * 1024 * 1024) throw Error('文件超过 32 MB。');
    }
    if (this.rootFor(absolute) !== root) throw Error('WORKSPACE_INVALID');
    return absolute;
  }
}
