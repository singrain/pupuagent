import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';
import { Type } from '@earendil-works/pi-ai';
import { jsonToolResult } from '../tool-result.mjs';

// Persist the intent before dispatch. A lost reply must never start a second turn.
export class WindowsJobs {
  items=[];
  active=null;
  constructor(root) { this.path=join(root,'windows-jobs.json'); }
  async init() {
    this.items=await readJson(this.path,[]);
    for (const job of this.items) {
      if (job.status==='running') job.status='unknown';
    }
    if(this.items.length) await this.save();
  }
  save() { return writeJson(this.path,this.items); }
  list(session) {
    return this.items.filter(item=>!session || item.session===session)
      .map(({id,title,status,at,output})=>({id,title,status,at,output}));
  }
  stop(id,session) {
    if (!this.active || this.active.job.id!==id || (session && this.active.job.session!==session)) return false;
    this.active.controller.abort();
    return true;
  }
  async start(session,title,run,signal) {
    if (this.active || !session) throw Error('CODEX_BUSY');
    const job={id:randomUUID(),session,title:title.slice(0,160),at:new Date().toISOString(),status:'running'};
    const controller=new AbortController();
    this.active={job,controller};
    const previous=this.items;
    this.items=[job,...previous.slice(0,19)];
    try { await this.save(); }
    catch (error) { this.items=previous; this.active=null; throw error; }
    if(signal?.aborted) controller.abort();
    this.active.done=(async()=>{
      try {
        controller.signal.throwIfAborted();
        const result=await run(controller.signal);
        if(result.isError) job.status='unknown';
        else {
          job.output=JSON.parse(result.content[0].text).output;
          job.status='completed';
        }
      } catch { job.status=controller.signal.aborted?'stopped':'unknown'; }
      finally {
        try { await this.save(); } catch { console.error('WINDOWS_JOB_SAVE_FAILED'); }
        this.active=null;
      }
    })();
    return job.id;
  }
  tool(session) {
    return {
      name:'codex_background',label:'后台委托',description:'只查询本会话已委托的后台任务。无 id 列表，有 id 返回该结果。用户明确要求停止时传 stop 和 id，停止不代表已撤销修改。状态不明时不要重发。',
      parameters:Type.Object({id:Type.Optional(Type.String()),stop:Type.Optional(Type.Boolean())},{additionalProperties:false}),
      execute:async(_,args)=>{
        if(!session) throw Error('INVALID_SESSION');
        if(args.stop) return jsonToolResult({requested:this.stop(args.id,session)});
        const jobs=this.list(session);
        return jsonToolResult(args.id ? jobs.find(j=>j.id===args.id) || {error:'NOT_FOUND'} : jobs.map(({output,...info})=>info));
      },
    };
  }
}
