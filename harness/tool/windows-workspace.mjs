import { link, mkdir, lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, parse, relative, resolve } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { absoluteHostPath, insideHostPath } from '../store/host-path.mjs';
import { documentMime } from '../store/inbound-attachments.mjs';
import { jsonToolResult } from '../tool-result.mjs';

const maxText = 128 * 1024;
const operations = ['list', 'read', 'find', 'lines', 'sha256', 'stat', 'tree', 'head', 'tail'];
const pathField = Type.String({maxLength: 512});
const failure = error => ({...jsonToolResult({error}), isError:true});
const same = (a,b) => a.dev === b.dev && a.ino === b.ino;

function partsOf(path) {
  if (path === '.') return [];
  const parts = path.split('/');
  if (path.length > 512 || parts.some(part => !part || part.startsWith('.') ||
      /[<>:"\\|?*~\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(part))) throw Error();
  return parts;
}

async function grantFolder(selected, protectedRoot) {
  if (!absoluteHostPath(selected) || (process.platform === 'win32' && !/^[a-z]:\\/i.test(selected))) throw Error();
  const root = await realpath(selected);
  const info = await lstat(selected);
  const privateDir = await realpath(protectedRoot);
  if (!info.isDirectory() || relative(resolve(selected),root) || root === parse(root).root ||
      insideHostPath(root,privateDir)) throw Error();
  return {root, info, privateDir};
}

// Do not follow junctions, short names or file aliases. Recheck the grant
// after a confirmation dialog, since it can stay open for several minutes.
async function target(grant, parts, create = false) {
  const {root, info, privateDir} = grant;
  let path = root;
  let stat = await lstat(root);
  if (!stat.isDirectory() || !same(info,stat) || relative(root,await realpath(root))) throw Error();
  for (const [i,part] of parts.entries()) {
    path = join(path, part);
    if (!insideHostPath(path,root) || insideHostPath(path,privateDir)) throw Error();
    try { stat = await lstat(path); }
    catch (error) {
      if (create && i === parts.length-1 && error.code === 'ENOENT') return {path};
      throw error;
    }
    if (relative(path,await realpath(path)) || !(stat.isDirectory() ||
        (i === parts.length-1 && stat.isFile() && stat.nlink === 1))) throw Error();
  }
  return {path, stat};
}

async function textAt({path,stat}) {
  if (!stat.isFile() || stat.size > maxText || documentMime(path) !== 'text/plain') throw Error();
  const file = await open(path,'r');
  try {
    const info = await file.stat();
    if (!same(stat,info) || info.nlink !== 1 || info.size !== stat.size) throw Error();
    const bytes = Buffer.alloc(info.size + 1);
    const {bytesRead} = await file.read(bytes,0,bytes.length,0);
    if (bytesRead !== info.size || bytes.subarray(0,bytesRead).includes(0)) throw Error();
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,bytesRead));
  } finally { await file.close(); }
}

async function save(grant, parts, content, ask, signal) {
  const original = await target(grant,parts,true);
  const previous = original.stat ? await textAt(original) : null;
  if (previous === content) return jsonToolResult({unchanged:true});
  const approved = await ask('saveText',{path:original.path, previous, content});
  signal?.throwIfAborted();
  if (approved !== true) return failure('USER_DECLINED');
  const current = await target(grant,parts,true);
  if (previous === null ? current.stat : !current.stat || !same(original.stat,current.stat) ||
      await textAt(current) !== previous) return failure('FILE_CHANGED');
  const path = current.path;
  const temp = join(dirname(path),'.pupu-'+randomUUID()+'.tmp');
  const file = await open(temp,'wx',0o600);
  try {
    try { await file.writeFile(content); await file.sync(); }
    finally { await file.close(); }
    const latest = await target(grant,parts,true);
    signal?.throwIfAborted();
    if (previous === null) {
      // Linking never replaces a file created while the preview was open.
      await link(temp,path);
    } else {
      if (!latest.stat || !same(current.stat,latest.stat) ||
          latest.stat.mtimeMs !== current.stat.mtimeMs || latest.stat.size !== current.stat.size) {
        return failure('FILE_CHANGED');
      }
      await rename(temp,path);
    }
  } finally {
    await unlink(temp).catch(()=>{});
  }
  return jsonToolResult({saved:true, bytes:Buffer.byteLength(content)});
}

async function query(grant, parts, args, signal, inspect) {
  const {operation,query} = args;
  const entry = await target(grant,parts);
  if (operation === 'stat') return {directory:entry.stat.isDirectory(),bytes:entry.stat.size,modified:entry.stat.mtime};
  if (operation === 'tree') {
    if (!entry.stat.isDirectory()) throw Error();
    const queue=[parts], entries=[];
    let visited=0;
    while (queue.length) {
      const parent=queue.shift();
      const dir=await target(grant,parent);
      for await (const child of await opendir(dir.path)) {
        signal?.throwIfAborted();
        if (++visited>1000 || entries.length>=200) return {entries,truncated:true};
        const path=[...parent,child.name];
        try {
          partsOf(path.join('/'));
          const info=await target(grant,path);
          entries.push({path:path.join('/'),directory:info.stat.isDirectory()});
          if(info.stat.isDirectory()) queue.push(path);
        } catch { /* Omit links, private files and inaccessible children. */ }
      }
    }
    return {entries,truncated:false};
  }
  if (operation === 'list') {
    if (!entry.stat.isDirectory()) throw Error();
    const entries = [];
    for await (const item of await opendir(entry.path)) {
      signal?.throwIfAborted();
      if (entries.length === 100) return {entries,truncated:true};
      if (item.name.startsWith('.') || !(item.isFile() || item.isDirectory()) ||
          insideHostPath(join(entry.path,item.name),grant.privateDir)) continue;
      entries.push({name:item.name,directory:item.isDirectory()});
    }
    return {entries,truncated:false};
  }
  if (operation === 'lines' || operation === 'sha256') return inspect(operation,entry.path,signal);
  const text = await textAt(entry);
  if (operation === 'read') return {text};
  if (operation === 'head' || operation === 'tail') {
    const lines=text.split(/\r?\n/);
    return {lines:operation==='head'?lines.slice(0,20):lines.slice(-20),truncated:lines.length>20};
  }
  const matches = [];
  for (const [i,line] of text.split(/\r?\n/).entries()) {
    const index = line.indexOf(query);
    if (index < 0) continue;
    if (matches.length === 50) return {matches,truncated:true};
    matches.push({line:i+1,text:line.slice(Math.max(0,index-80),index+query.length+80)});
  }
  return {matches,truncated:false};
}

// One closure per foreground send. No directory is stored in history or settings.
export function workspaceTools(ask, protectedRoot, inspect) {
  if (!protectedRoot) return [];
  let grant;
  const tool = (name,description,fields,writing) => ({
    name,label:description,description,
    parameters:Type.Object({path:pathField,...fields},{additionalProperties:false}),
    execute:async (_id,args,signal) => {
      try {
        signal?.throwIfAborted();
        const parts = partsOf(args.path);
        if (writing==='directory') {
          if(!parts.length) return failure('INVALID_DIRECTORY');
        } else if (writing) {
          if (!parts.length || !/\.(txt|md|markdown|csv|tsv|jsonl?)$/i.test(args.path) ||
              typeof args.content !== 'string' || args.content.includes('\0') ||
              Buffer.byteLength(args.content)>maxText) return failure('INVALID_TEXT');
        } else if (!operations.includes(args.operation) || args.operation === 'find' &&
            (typeof args.query !== 'string' || !args.query || args.query.length>256)) return failure('INVALID_OPERATION');
        grant ??= Promise.resolve(ask('workspace')).then(path => path ? grantFolder(path,protectedRoot) : null);
        const folder = await grant;
        signal?.throwIfAborted();
        if (!folder) return failure('USER_DECLINED');
        if (writing==='directory') {
          const dest=await target(folder,parts,true);
          if (dest.stat) return failure('ALREADY_EXISTS');
          if (await ask('createFolder',{path:dest.path})!==true) return failure('USER_DECLINED');
          const checked=await target(folder,parts,true);
          signal?.throwIfAborted();
          if (checked.stat || checked.path!==dest.path) return failure('TARGET_CHANGED');
          await mkdir(checked.path);
          return jsonToolResult({created:true});
        }
        if (writing) return await save(folder,parts,args.content,ask,signal);
        return jsonToolResult(await query(folder,parts,args,signal,inspect));
      } catch {
        signal?.throwIfAborted();
        return failure('WORKSPACE_UNAVAILABLE');
      }
    },
  });
  return [
    tool('file_workspace','用户本轮选择的文件夹内只读操作。用 / 分隔相对路径，根目录用 .。list 列前100项；tree 递归列出200项；stat 查看大小与修改时间；head/tail 读取前后20行；read 读 UTF-8 文本（128 KiB）；find 用 query 在单个文本文件内查找原文；lines 和 sha256 限64 MiB。拒绝后不要重试。',{
      operation:Type.Union(operations.map(value=>Type.Literal(value))),query:Type.Optional(Type.String({maxLength:256})),
    },false),
    tool('file_create_folder','经用户确认在本轮工作目录下创建单个子目录，使用 / 分隔相对路径，父目录必须存在。',{},'directory'),
    tool('file_save_text','在本轮文件夹内新建或替换文本，用户逐次预览确认。用 / 分隔相对路径，父目录必须存在。仅 txt、md、markdown、csv、tsv、json、jsonl，完整内容最多128 KiB。先读取再修改，保留其他内容。',{
      content:Type.String({maxLength:maxText}),
    },true),
  ];
}
