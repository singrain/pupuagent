import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readdir, lstat } from 'node:fs/promises';
import { packageRequest, installPackage } from './linux-packages.mjs';
import { dirname, join, relative, resolve } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { jsonToolResult } from '../tool-result.mjs';

const bwrap = '/usr/bin/bwrap';
const isolation = ['--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL',
  '--ro-bind','/usr/bin','/usr/bin','--ro-bind','/usr/lib','/usr/lib','--ro-bind-try','/usr/lib64','/usr/lib64',
  '--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
  '--dev','/dev','--proc','/proc','--tmpfs','/tmp','--clearenv','--setenv','PATH','/usr/bin:/bin',
  '--setenv','HOME','/tmp','--setenv','LANG','C.UTF-8'];
const limits = ['--as=8589934592','--nproc=256','--fsize=16777216','--cpu=45','--core=0','--'];
const launcher = '/usr/bin/prlimit';
const env = {PATH:'/usr/bin:/bin', LANG:'C.UTF-8'};
const outputLimit = 65536;

const python = '/usr/bin/python3';
const isolate = fileURLToPath(new URL('./linux-isolate.py',import.meta.url));
const node = process.execPath;
const safeEnv = {...env, PATH:dirname(node)+':/usr/bin:/bin', HOME:'/nonexistent',
  // Offline Node must not require the host OpenSSL configuration on Ubuntu.
  OPENSSL_CONF:'/dev/null', NODE_OPTIONS:'--max-old-space-size=256 --disable-wasm-trap-handler', PYTHONDONTWRITEBYTECODE:'1'};

function invocation(backend,root,cwd,mode,command,paths) {
  const writable = mode === 'write';
  if (backend === 'landlock') return {
    args:[...limits,python,'-IS',isolate,root,mode,node,command],
    options:{cwd,env:{...safeEnv,...(paths.length ? {PYTHONPATH:paths.join(':')} : {})}},
  };
  const args = [...limits,bwrap,...isolation,'--ro-bind',node,'/runtime/node',
    '--setenv','PATH','/runtime:/usr/bin:/bin','--setenv','NODE_OPTIONS',safeEnv.NODE_OPTIONS,
    '--setenv','OPENSSL_CONF',safeEnv.OPENSSL_CONF,
    '--setenv','PYTHONDONTWRITEBYTECODE','1',
    writable ? '--bind' : '--ro-bind',root,'/workspace',
    '--chdir', resolve('/workspace',relative(root,cwd))];
  if (paths.length) args.push('--setenv','PYTHONPATH',paths.map(path=>resolve('/workspace',relative(root,path))).join(':'));
  return {args:[...args,'--','/bin/sh','-c',command], options:{env,cwd:'/'}};
}

function probe(root) {
  if (process.platform !== 'linux') return null;
  for (const backend of ['bwrap','landlock']) {
    const {args,options} = invocation(backend,root,root,'read','echo pupu-isolated',[]);
    const result = spawnSync(launcher,args,{...options,timeout:3000});
    if (result.status === 0 && result.stdout.toString().trim() === 'pupu-isolated') return backend;
  }
  return null;
}

// A mount would also expose hard links or sockets that individual file tools refuse.
async function inspect(root,signal) {
  const dirs = [root];
  let count = 0;
  while (dirs.length) {
    const dir = dirs.pop();
    for (const name of await readdir(dir)) {
      signal.throwIfAborted();
      if (++count > 30000) throw Error('目录过大，无法安全执行命令。');
      const path = join(dir,name);
      const info = await lstat(path);
      if (info.isDirectory()) dirs.push(path);
      else if (!info.isFile() || info.nlink !== 1) throw Error('工作目录内有链接或特殊文件，不能执行命令。');
    }
  }
}

async function runIsolated(backend,root,cwd,mode,command,seconds,signal) {
  await inspect(root,signal);
  const lib = join(cwd,'.pupu-python');
  const paths = (await readdir(lib,{withFileTypes:true}).catch(()=>[]))
    .filter(e=>e.isDirectory() && !e.name.startsWith('.') && !e.name.includes(':')).map(e=>join(lib,e.name));
  const {args,options} = invocation(backend,root,cwd,mode,command,paths);
  signal.throwIfAborted();
  return new Promise((done,fail) => {
    const child = spawn(launcher,args,{...options,detached:true,stdio:['ignore','pipe','pipe']});
    const terminate = () => {
      if (child.pid) try { process.kill(-child.pid,'SIGKILL'); } catch { /* Already exited. */ }
    };
    child.once('exit',terminate);
    let size = 0, reason;
    const stop = why => { reason = why; terminate(); };
    const cancel = () => stop(signal.reason?.name === 'TimeoutError' ? '命令超时' : '命令已取消');
    const timer = setTimeout(() => stop('命令超时'),seconds * 1000);
    signal?.addEventListener('abort',cancel,{once:true});
    const collect = stream => {
      const chunks = [];
      stream.on('data', chunk => {
        size += chunk.length;
        if (size > outputLimit) stop('输出超过 64 KB');
        else chunks.push(chunk);
      });
      return () => Buffer.concat(chunks).toString();
    };
    const stdout = collect(child.stdout), stderr = collect(child.stderr);
    child.once('error',fail);
    child.once('close',code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);
      if (reason) fail(Error(reason));
      else done({exitCode:code ?? -1, stdout:stdout(), stderr:stderr()});
    });
  });
}

// These operations never pass user input to a shell. They also work inside
// containers where unprivileged namespaces are unavailable.
async function builtin(files, cwd, command) {
  if (command === 'pwd') return cwd;
  const [,op,path] = /^(ls|wc -l|sha256sum)(?: +(.+))?$/.exec(command) || [];
  if (!op || (!path && op !== 'ls')) throw Error('命令不受支持');
  const target = await files.guard(resolve(cwd,path || '.'));
  if (op === 'ls') return (await files.entries(target)).map(e => e.name).sort().join('\n');
  const bytes = await files.read(target);
  return op === 'wc -l' ? String(bytes.reduce((sum,b) => sum + Number(b === 10),0)) :
    createHash('sha256').update(bytes).digest('hex');
}

export class LinuxCommands {
  constructor(files, approve) {
    this.files = files;
    this.approve = approve;
    this.shell = probe(files.workspace);
    this.packages = process.platform === 'linux' && spawnSync(launcher,['--',python,'-IS','-c','import tarfile,zipfile'],{env,timeout:3000}).status === 0;
    this.description = 'Linux 已授权目录。cwd 用实际路径，默认 mode=read。权限由宿主在当前连接确认或复用。' + (this.shell
      ? '隔离 Shell 无网络，可用 node 和已安装的 python3。写入需 mode=write。' + (this.shell === 'bwrap' ? '授权目录映射为 /workspace。' : '使用相对路径。')
      : '仅支持 pwd、ls [路径]、wc -l 文件、sha256sum 文件。路径原样传递，不支持 shell 或引号。') +
      (this.packages ? 'mode=install 单独确认联网，仅支持 npm install 包名@精确版本 或 pip install 包名==精确版本。只装单个包到 cwd，不执行脚本、不覆盖、不自动装传递依赖，Python 仅支持纯 py3 wheel。' : '');
  }
  tools() {
    return [{
      name:'run_command', label:'执行 Linux 命令', description:this.description,
      parameters:Type.Object({command:Type.String({minLength:1,maxLength:2000}), cwd:Type.String(),
        mode:Type.Optional(Type.String({enum:['read','write','install']})),
        reason:Type.String({minLength:1,maxLength:240}), timeoutSeconds:Type.Optional(Type.Integer({minimum:1,maximum:60}))}),
      execute:async (_id, args, signal) => {
        const {command, reason, mode='read', timeoutSeconds=30} = args;
        if (args.execution || !['read','write','install'].includes(mode) || !Number.isInteger(timeoutSeconds) ||
            timeoutSeconds<1 || timeoutSeconds>60 || typeof command !== 'string' || !command.trim() ||
            !reason?.trim() || command.length>2000 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(command+args.cwd+reason))
          throw Error('命令参数无效');
        const spec = mode === 'install' && this.packages ? packageRequest(command) : null;
        if (!spec && !this.shell && (mode !== 'read' || !/^(pwd|ls(?: +.+)?|(?:wc -l|sha256sum) +.+)$/.test(command))) throw Error(this.description);
        if (mode === 'install' && !spec) throw Error(this.description);
        const cwd = await this.files.guard(args.cwd);
        const root = this.files.rootFor(cwd);
        if (!(await this.files.stats(cwd)).isDirectory()) throw Error('工作目录无效');
        signal?.throwIfAborted();
        const request = {root,cwd,mode,command,reason};
        const run = async active => {
          await this.files.guard(cwd);
          const timed = AbortSignal.any([active,AbortSignal.timeout(timeoutSeconds*1000)]);
          timed.throwIfAborted();
          if (spec) return installPackage(this.files,cwd,spec,timed);
          if (this.shell) return runIsolated(this.shell,root,cwd,mode,command,timeoutSeconds,timed);
          const stdout = await builtin(this.files,cwd,command);
          if (Buffer.byteLength(stdout)>outputLimit) throw Error('输出超过 64 KB');
          return {exitCode:0,stdout,stderr:''};
        };
        if (typeof this.approve !== 'function') return jsonToolResult(await this.approve.execute(request,signal,run));
        if (!await this.approve(request)) throw Error('未获本次授权，命令未执行。');
        return jsonToolResult(await run(signal ?? new AbortController().signal));
      },
    }];
  }
}
