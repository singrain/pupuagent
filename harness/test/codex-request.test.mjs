import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { AppStore } from '../store.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
import { FileAccess } from '../store/files.mjs';
import { CodexTasks } from '../channels/codex-tasks.mjs';
import { CallbackInbox } from '../channels/callbacks.mjs';
test('real PI delegates once, settles as waiting_external, and the independent Codex result returns to the exact source session',async t=>{
 const root=await mkdtemp(join(tmpdir(),'pupu-codex-request-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'public-project');await mkdir(workspace);const store=new AppStore(root);await store.init();const engine=new PiEngine(store);await engine.init();
 engine.files=new FileAccess(join(root,'private'));await engine.files.setRoots([workspace]);
 const inbox=new CallbackInbox(root,{resolveSession:async id=>({id})});let dispatch=0;const approvals=[];
 const jobs=new CodexTasks(root,{files:engine.files,inbox,resolveSession:async id=>({id}),executable:async()=>'/PUBLIC/codex',host:async(name,args)=>{approvals.push(name);return name==='codexAuthorize'?{approved:true}:{};},client:()=>Object.assign(new EventEmitter(),{
  connect:async function(){return this;},request:async(method)=>{if(method==='thread/start')return{thread:{id:'PUBLIC_THREAD'}};if(method==='turn/start'){dispatch++;return{turn:{id:'PUBLIC_TURN'}};}return{};},
  waitTurn:async()=>({id:'PUBLIC_TURN',status:'completed',items:[{type:'agentMessage',phase:'final_answer',text:'我是 Codex。PUBLIC_DONE'}]}),close:async()=>{}
 })});t.after(()=>jobs.close());engine.codexTasks=jobs;
 let phase=0;const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);phase++;
  assert.ok(body.tools.some(tool=>tool.function.name==='codex_task'));
  const call=(name,args)=>({index:0,id:'PUBLIC_'+phase,type:'function',function:{name,arguments:JSON.stringify(args)}});
  let delta,stop='tool_calls';
  if(phase===1)delta={role:'assistant',tool_calls:[call('codex_task',{request_id:'PUBLIC_JOB',backend:'cli',target:'new',cwd:workspace,message:'Only PUBLIC fixture work'})]};
  else if(phase===2)delta={role:'assistant',tool_calls:[call('report_task_state',{state:'continue',reason:'Codex task accepted; its result will return independently',next_step:'Wait for the saved Codex task result',next_step_mode:'wait_external'})]};
  else{delta={role:'assistant',content:'已交给 Codex，结果会回到这里。'};stop='stop';}
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(`data: ${JSON.stringify({id:'r'+phase,object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason:stop}]})}\n\ndata: [DONE]\n\n`);
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const reply=await engine.run({provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`},'public-fixture','让Codex新开一个任务处理公开测试项目');
 assert.match(reply,/交给 Codex/);assert.equal(phase,3);
 let result;for(let i=0;i<100;i++){try{result=await inbox.status('codex-result-PUBLIC_JOB');break;}catch{await new Promise(resolve=>setTimeout(resolve,5));}}
 assert.ok(result);const job=(await jobs.records())[0];assert.equal(result.sessionId,job.sessionId);assert.ok(result.message.includes('PUBLIC_DONE'));assert.equal(dispatch,1);assert.equal(approvals.filter(n=>n==='codexAuthorize').length,1);
});
