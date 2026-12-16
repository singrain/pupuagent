import { lstat, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FileAccess } from './files.mjs';

// The only grant comes from the operator at startup, never from a model or
// browser path. Keep the default workspace separate from its sibling secrets.
export class LinuxFiles extends FileAccess {
  async init(directory) {
    const data = await realpath(this.protectedRoot);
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
    return this;
  }

  async guard(path, writing = false) {
    const root = this.workspace;
    const absolute = resolve(root, path);
    if (absolute !== root && !absolute.startsWith(root + sep)) throw Error('路径在 Linux 工作目录之外。');
    let cursor = root;
    const parts = relative(root, absolute).split(sep).filter(Boolean);
    for (let i = 0; i <= parts.length; i++) {
      if (i) cursor = join(cursor, parts[i-1]);
      let info;
      try { info = await lstat(cursor); }
      catch (e) { if (i && e.code === 'ENOENT') break; throw e; }
      if (info.isDirectory()) continue;
      if (i === 0 || !info.isFile() || info.nlink !== 1) throw Error('不支持链接或特殊文件。');
      if (!writing && info.size > 32 * 1024 * 1024) throw Error('文件超过 32 MB。');
    }
    return absolute;
  }
}
