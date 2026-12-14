import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexTasks, desktopTaskTurn } from '../channels/codex-tasks.mjs';
import { CallbackInbox } from '../channels/callbacks.mjs';
const thread='a3d52e9b-77cb-50d4-a23e-3d8e3d290828';
const session='public-session';
async function fixture(t,{approve=true,desktopOwned=false,desktop=false,busy=false,failTurn=false}={}){
 const root=await mkdtemp(join(tmpdir(),'pupu-codex-task-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const calls=[];let starts=0;
 const inbox=new CallbackInbox(root,{resolveSession:async id=>{if(id!==session)throw Error('NOT_FOUND');return{id};}});
 const client=()=>Object.assign(new EventEmitter(),{
  connect:async function(){starts++;return this;},
  request:async function(method,params){calls.push({method,params});
   if(method==='thread/read')return {thread:{id:thread,cwd:root,status:{type:busy?'active':'idle'}}};
   if(method==='thread/items/list')return {data:[{turnId:'turn-public',item:{type:'agentMessage',phase:'final_answer',text:'我是 Codex。PUBLIC_DONE'}}]};
   if(method==='thread/turns/list')return {data:[{id:'turn-public',status:'completed',items:[{type:'agentMessage',text:'我是 Codex。PUBLIC_DONE'}]}]};
   if(method==='thread/start'||method==='thread/resume')return {thread:{id:thread}};
   if(method==='turn/start'){if(failTurn)throw Error('reply lost');return {turn:{id:'turn-public'}};}
   return {};
  },waitTurn:async()=>({id:'turn-public',status:'completed',items:[{type:'agentMessage',phase:'commentary',text:'not final'},{type:'agentMessage',phase:'final_answer',text:'我是 Codex。PUBLIC_DONE'}]}),
  close:async()=>calls.push({method:'close'})
 });
 const service=new CodexTasks(root,{files:{guard:async p=>{if(p!==root)throw Error('DENIED');return p;},stats:async()=>({isDirectory:()=>true})},host:async(method,args)=>{calls.push({method,params:args});return method==='codexAuthorize'?{approved:approve,cliStopped:true}:{};},inbox,resolveSession:inbox.resolveSession,client,
 executable:async()=>'/PUBLIC/codex',desktop:async()=>{
  if(!desktopOwned&&!desktop)throw Object.assign(Error('absent'),{code:'ENOENT'});
  return {owner:async()=>{if(!desktopOwned&&!desktop)throw Error('CURRENT_DESKTOP_THREAD_UNAVAILABLE');return 'owner';},ready:async()=>true,deliver:async(id,owner,turn)=>{calls.push({method:'desktop/deliver',params:turn});return{turnId:'turn-public'};},close:()=>{}};
 }});
 t.after(()=>service.close());
 const input={request_id:'public-job',backend:'cli',target:'new',cwd:root,message:'PUBLIC_TASK'};
 const wait=async id=>{for(let i=0;i<100;i++){const j=await service.read(id,session);if(['completed','failed','needs-review','interrupted','cancelled'].includes(j.status)&&j.replyStatus==='queued')return j;await new Promise(r=>setTimeout(r,5));}throw Error('fixture timeout');};
 return{service,root,calls,inbox,input,wait,starts:()=>starts};
}
test('new CLI task uses official sandboxed protocol and returns final result to exactly its originating Pupu session',async t=>{
 const f=await fixture(t);const receipt=await f.service.submit(session,f.input);assert.equal(receipt.status,'queued');
 const job=await f.wait(receipt.id);assert.equal(job.status,'completed');assert.equal(job.output,'我是 Codex。PUBLIC_DONE');
 const start=f.calls.find(c=>c.method==='thread/start');assert.equal(start.params.cwd,f.root);assert.equal(start.params.sandbox,'workspace-write');assert.equal(start.params.approvalPolicy,'on-request');assert.equal(start.params.approvalsReviewer,'user');
 const result=await f.inbox.status('codex-result-public-job');assert.equal(result.sessionId,session);assert.ok(result.message.startsWith('我是 Codex。'));assert.ok(result.message.includes(thread));
 assert.equal(f.calls.filter(c=>c.method==='turn/start').length,1);
 await assert.rejects(f.service.read(receipt.id,'other-session'),/NOT_IN_THIS_SESSION/);
});
test('request ID is idempotent, different inputs conflict, path or user denial dispatch nothing',async t=>{
 const f=await fixture(t);await f.service.submit(session,f.input);await f.wait('public-job');
 await f.service.submit(session,Object.fromEntries(Object.entries(f.input).reverse()));assert.equal(f.calls.filter(c=>c.method==='turn/start').length,1);
 await assert.rejects(f.service.submit(session,{...f.input,message:'CHANGED'}),/CONFLICT/);
 await assert.rejects(f.service.submit(session,{...f.input,request_id:'denied-path',cwd:'/PRIVATE'}),/DENIED/);
 const d=await fixture(t,{approve:false});await assert.rejects(d.service.submit(session,d.input),/CANCELLED/);assert.equal(d.starts(),0);
});
test('lost turn admission response becomes needs-review and is never replayed, including after restart',async t=>{
 const f=await fixture(t,{failTurn:true});await f.service.submit(session,f.input);const job=await f.wait('public-job');assert.equal(job.status,'needs-review');
 await f.service.recover();f.service.pump();await new Promise(r=>setTimeout(r,20));assert.equal(f.calls.filter(c=>c.method==='turn/start').length,1);
});
test('resume refuses active CLI or desktop owner rather than starting a second writer',async t=>{
 for(const options of [{busy:true},{desktopOwned:true}]){
  const f=await fixture(t,options);await f.service.submit(session,{...f.input,target:'existing',thread_id:thread});const job=await f.wait('public-job');assert.equal(job.status,'failed');assert.equal(f.calls.filter(c=>c.method==='thread/resume').length,0);assert.equal(f.calls.filter(c=>c.method==='turn/start').length,0);
 }
});
test('desktop existing targets its actual owner and collects only the exact admitted turn without resume',async t=>{
 const f=await fixture(t,{desktop:true});await f.service.submit(session,{...f.input,backend:'desktop',target:'existing',thread_id:thread});const job=await f.wait('public-job');assert.equal(job.status,'completed');
 assert.equal(f.calls.filter(c=>c.method==='desktop/deliver').length,1);assert.equal(f.calls.filter(c=>['thread/resume','turn/start'].includes(c.method)).length,0);
 const turn=f.calls.find(c=>c.method==='desktop/deliver').params;assert.equal(turn.request.threadId,thread);assert.ok(turn.request.input[0].text.startsWith('我是 Pupu。'));
 assert.equal(desktopTaskTurn(job).request.clientUserMessageId,turn.request.clientUserMessageId);
});
test('desktop new presents the completed conversation only after releasing its headless owner',async t=>{
 const f=await fixture(t);await f.service.submit(session,{...f.input,backend:'desktop'});await f.wait('public-job');
 const close=f.calls.findIndex(c=>c.method==='close'),open=f.calls.findIndex(c=>c.method==='codexPresentThread');assert.ok(close>=0&&open>close);
});
test('recovery never restarts unfinished work and queues an honest interruption result',async t=>{
 const f=await fixture(t);await f.service.records();
 const job={id:'public-unfinished',sessionId:session,backend:'cli',target:'new',cwd:f.root,status:'dispatching',createdAt:new Date().toISOString(),message:'PUBLIC'};
 await f.service.update(job,{});await f.service.recover();f.service.pump();
 const recovered=await f.wait('public-unfinished');assert.equal(recovered.status,'interrupted');assert.equal(f.starts(),0);
 const result=await f.inbox.status('codex-result-public-unfinished');assert.ok(result.message.includes('interrupted'));assert.equal(result.sessionId,session);
});

test('cancelling an independent active task interrupts its exact turn and does not replay or notify another session',async t=>{
 const f=await fixture(t);let entered;const ready=new Promise(resolve=>entered=resolve);const original=f.service.clientFactory;
 f.service.clientFactory=(...args)=>{const c=original(...args);c.waitTurn=async(_thread,_turn,signal)=>{entered();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('CANCELLED')),{once:true}));};return c;};
 await f.service.submit(session,f.input);await ready;await f.service.cancel('public-job',session);
 const job=await f.wait('public-job');assert.equal(job.status,'interrupted');
 assert.equal(f.calls.filter(c=>c.method==='turn/interrupt').length,1);assert.equal(f.calls.filter(c=>c.method==='turn/start').length,1);
 const result=await f.inbox.status('codex-result-public-job');assert.equal(result.sessionId,session);assert.ok(result.message.includes('interrupted'));
});
test('two queued jobs for one conversation are serialized until the first turn has ended',async t=>{
 const f=await fixture(t);let release,entered;const ready=new Promise(resolve=>entered=resolve);const original=f.service.clientFactory;let waits=0;
 f.service.clientFactory=(...args)=>{const c=original(...args);c.waitTurn=async()=>{if(++waits===1){entered();await new Promise(resolve=>release=resolve);}return {id:'turn-public',status:'completed',items:[{type:'agentMessage',text:'PUBLIC'}]};};return c;};
 const first={...f.input,target:'existing',thread_id:thread};await f.service.submit(session,first);await ready;
 await f.service.submit(session,{...first,request_id:'public-job-2'});await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(f.calls.filter(c=>c.method==='turn/start').length,1);assert.equal((await f.service.read('public-job-2',session)).status,'queued');
 release();await f.wait('public-job');await f.wait('public-job-2');assert.equal(f.calls.filter(c=>c.method==='turn/start').length,2);
});

test('指定模型时下发给新 CLI 会话', async t => {
 const f=await fixture(t);
 await f.service.submit(session,{...f.input,model:'gpt-5.6-sol'});
 await f.wait('public-job');
 const start=f.calls.find(c=>c.method==='thread/start');
 assert.equal(start.params.model,'gpt-5.6-sol','新建会话应该用指定的模型');
});

test('续已有会话时不下发模型', async t => {
 const f=await fixture(t);
 await f.service.submit(session,{...f.input,target:'existing',thread_id:thread,model:'gpt-5.6-sol'});
 await f.wait('public-job');
 const resume=f.calls.find(c=>c.method==='thread/resume');
 assert.equal(resume.params.model,undefined,'往别人的会话里塞模型会把它改掉');
});

test('桌面端不下发模型', async t => {
 const f=await fixture(t,{desktop:true});
 await f.service.submit(session,{...f.input,backend:'desktop',target:'existing',thread_id:thread,model:'gpt-5.6-sol'});
 await f.wait('public-job');
 const deliver=f.calls.find(c=>c.method==='desktop/deliver');
 assert.equal(deliver.params.request.model,undefined,'IPC 结构里没有 model 字段');
});

test('空字符串等于没指定', async t => {
 const f=await fixture(t);
 await f.service.submit(session,{...f.input,model:'   '});
 await f.wait('public-job');
 const start=f.calls.find(c=>c.method==='thread/start');
 assert.equal('model' in start.params,false,'空白不该被当成模型名下发');
});
