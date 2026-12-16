import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { relative, resolve } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { jsonToolResult } from '../tool-result.mjs';

const bwrap = '/usr/bin/bwrap';
const isolation = ['--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL',
  '--ro-bind','/usr/bin','/usr/bin','--ro-bind','/usr/lib','/usr/lib','--ro-bind-try','/usr/lib64','/usr/lib64',
  '--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
  '--dev','/dev','--proc','/proc','--tmpfs','/tmp','--clearenv','--setenv','PATH','/usr/bin:/bin',
  '--setenv','HOME','/tmp','--setenv','LANG','C.UTF-8'];
const limits = ['--as=805306368','--nproc=32','--fsize=16777216','--cpu=30','--'];
const launcher = '/usr/bin/prlimit';
const env = {PATH:'/usr/bin:/bin', LANG:'C.UTF-8'};
const outputLimit = 65536;

function runIsolated(root, cwd, command, seconds, signal) {
  const args = [...limits, bwrap, ...isolation, '--ro-bind',root,'/workspace',
    '--chdir',resolve('/workspace',relative(root,cwd)), '--','/bin/sh','-c',command];
  return new Promise((done,fail) => {
    const child = spawn(launcher,args,{env,cwd:'/',stdio:['ignore','pipe','pipe']});
    let size = 0, reason;
    const stop = why => { reason = why; child.kill('SIGKILL'); };
    const cancel = () => stop('命令已取消');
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
    this.shell = process.platform === 'linux' && spawnSync(launcher,
      [...limits,bwrap,...isolation,'--','/bin/true'],{cwd:'/',env,timeout:3000}).status === 0;
    this.description = 'Linux 工作目录只读检查，每次须用户确认。' + (this.shell
      ? '命令在隔离环境执行，工作目录映射为 /workspace。无网络，临时写入仅用 /tmp。'
      : '仅支持 pwd、ls [路径]、wc -l 文件、sha256sum 文件。路径原样传递，不支持 shell 或引号。');
  }
  tools() {
    return [{
      name:'run_command', label:'检查 Linux 工作目录', description:this.description,
      parameters:Type.Object({command:Type.String({minLength:1,maxLength:2000}), cwd:Type.String(),
        reason:Type.String({minLength:1,maxLength:240}), timeoutSeconds:Type.Optional(Type.Integer({minimum:1,maximum:60}))}),
      execute:async (_id, args, signal) => {
        const {command, reason, timeoutSeconds=30} = args;
        if (args.execution || !Number.isInteger(timeoutSeconds) || timeoutSeconds<1 || timeoutSeconds>60 ||
            !command?.trim() || command.length>2000 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(command+args.cwd+reason)) throw Error('命令参数无效');
        if (!this.shell && !/^(pwd|ls(?: +.+)?|(?:wc -l|sha256sum) +.+)$/.test(command)) throw Error(this.description);
        const cwd = await this.files.guard(args.cwd);
        if (!(await this.files.stats(cwd)).isDirectory()) throw Error('工作目录无效');
        signal?.throwIfAborted();
        if (!await this.approve({cwd, command, reason})) throw Error('未获本次授权，命令未执行。');
        await this.files.guard(cwd);
        signal?.throwIfAborted();
        if (this.shell) return jsonToolResult(await runIsolated(this.files.workspace,cwd,command,timeoutSeconds,signal));
        const stdout = await builtin(this.files,cwd,command);
        if (Buffer.byteLength(stdout)>outputLimit) throw Error('输出超过 64 KB');
        return jsonToolResult({exitCode:0,stdout,stderr:''});
      },
    }];
  }
}
