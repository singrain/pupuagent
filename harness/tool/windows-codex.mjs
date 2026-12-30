import { basename, delimiter, join, parse, relative, resolve } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { Type } from '@earendil-works/pi-ai';
import { CodexClient, finalAnswer } from '../channels/codex-client.mjs';
import { jsonToolResult } from '../tool-result.mjs';
import { absoluteHostPath, insideHostPath } from '../store/host-path.mjs';

const failure = error => ({...jsonToolResult({error}),isError:true});
const local = path => absoluteHostPath(path) && (process.platform !== 'win32' || /^[a-z]:\\/i.test(path));

async function locate(ask) {
  // Never launch a .cmd shim or resolve a program relative to the project.
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!local(dir)) continue;
    const path = join(dir,'codex.exe');
    if (await lstat(path).then(s=>s.isFile(),()=>false)) return path;
  }
  return ask('codexBinary');
}

export function windowsCodex(ask, protectedRoot, {
  jobs, session, find = locate, client = (binary,cwd) => new CodexClient(binary,cwd),
} = {}) {
  let running = false;
  const description = '仅在用户明确要求时交给本机 Codex CLI 新会话。用户选择项目，核对完整任务和权限后执行。默认只读，确需修改时才申请 edit。默认同步返回结果；用户明确要求后台运行时才用 background，随后用 codex_background 查询，未知结果不要重发。不支持接管已有会话。';
  return {
    name:'codex_consult', label:'委托本机 Codex', description,
    parameters:Type.Object({message:Type.String({minLength:1,maxLength:12000}), edit:Type.Optional(Type.Boolean()),background:Type.Optional(Type.Boolean())},{additionalProperties:false}),
    execute:async (_id,args,signal) => {
      const background=args?.background===true;
      if (background && (!jobs || !session)) return failure('INVALID_SESSION');
      if (running || jobs?.active) return failure('CODEX_BUSY');
      if (typeof args?.message !== 'string' || !args.message.trim() || args.message.length>12000) return failure('INVALID_TASK');
      running = true;
      let rpc, threadId, turnId, dispatched = false;
      try {
        signal?.throwIfAborted();
        const selected = await find(ask);
        if (!selected) return failure('CODEX_NOT_SELECTED');
        if (!local(selected) || basename(selected).toLowerCase() !== 'codex.exe') return failure('INVALID_CLI');
        const binary = await realpath(selected);
        if (!local(binary) || basename(binary).toLowerCase() !== 'codex.exe' || !(await lstat(binary)).isFile()) return failure('INVALID_CLI');
        signal?.throwIfAborted();
        const project = await ask('codexProject',{binary,message:args.message});
        if (!project) return failure('USER_DECLINED');
        if (!local(project)) return failure('INVALID_PROJECT');
        const cwd = await realpath(project);
        const privateDir = await realpath(protectedRoot);
        if (!local(cwd) || relative(resolve(project),cwd) || !(await lstat(project)).isDirectory() ||
            cwd === parse(cwd).root || insideHostPath(cwd,privateDir) || insideHostPath(privateDir,cwd) ||
            insideHostPath(binary,cwd)) return failure('INVALID_PROJECT');
        const edit = args.edit === true;
        signal?.throwIfAborted();
        const approved = await ask('codexTask',{binary,cwd,message:args.message,edit,background});
        if (approved !== true) return failure('USER_DECLINED');
        signal?.throwIfAborted();
        const perform=async signal=>{
          try {
            signal?.throwIfAborted();
            if (await realpath(binary) !== binary || await realpath(cwd) !== cwd) return failure('TARGET_CHANGED');
            rpc = client(binary,cwd);
            await rpc.connect();
            signal?.throwIfAborted();
            const loaded = await rpc.request('thread/start',{
              cwd, approvalPolicy:'never', sandbox:edit ? 'workspace-write' : 'read-only',
            });
            threadId = loaded?.thread?.id;
            if (!threadId) return failure('CODEX_START_FAILED');
            signal?.throwIfAborted();
            dispatched = true;
            const started = await rpc.request('turn/start',{threadId,input:[{type:'text',text:args.message}]});
            turnId = started?.turn?.id;
            if (!turnId) return failure('CODEX_RESULT_UNKNOWN');
            const timeout = AbortSignal.timeout(background ? 900000 : 300000);
            const turn = await rpc.waitTurn(threadId,turnId,signal ? AbortSignal.any([signal,timeout]) : timeout);
            const output = finalAnswer(turn);
            if (turn.status !== 'completed' || !output) return failure('CODEX_NO_RESULT');
            return jsonToolResult({output:output.slice(0,50000),truncated:output.length>50000});
          } catch {
            if (turnId) await rpc.request('turn/interrupt',{threadId,turnId},3000).catch(()=>{});
            signal?.throwIfAborted();
            return failure(dispatched ? 'CODEX_RESULT_UNKNOWN' : 'CODEX_START_FAILED');
          } finally {
            await rpc?.close().catch(()=>{});
          }
        };
        if (background) return jsonToolResult({id:await jobs.start(session,args.message,perform,signal),background:true});
        return await perform(signal);
      } catch {
        signal?.throwIfAborted();
        return failure('CODEX_START_FAILED');
      } finally {
        running = false;
      }
    },
  };
}
