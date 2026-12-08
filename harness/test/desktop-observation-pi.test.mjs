import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AppStore} from '../store.mjs';
import {PiEngine} from '../agent/pi-engine.mjs';
import {FullComputerUse} from '../computer/computer-full.mjs';
import {FileAccess} from '../store/files.mjs';
import {CommandAccess} from '../tool/commands.mjs';
test('real foreground PI loop recovers observation mismatch but cannot bypass it with commands or Codex', {timeout:15000}, async t=>{
 const root=await mkdtemp(join(tmpdir(),'pupu-observation-pi-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new AppStore(root);await store.init();const engine=new PiEngine(store);await engine.init();engine.network={tools:()=>[]};engine.search={tools:()=>[]};
 let commands=0,codex=0,actions=0,reads=0,phase=0;
 const target={pid:42,windowId:7,bundleId:'example.fixture',launchDate:1};
 const host=async(name,args)=>{
  if(name==='desktopConfirmTool')return{approved:true,targets:[target],authorizationRevision:'1'.repeat(64)};
  if(name==='desktopValidateTool')return args._desktopRecovery?{recoveryValid:true}:true;
  if(name==='fileOp')return args.op==='stat'?{directory:true}:args.path;
  if(name==='runCommand'){commands++;return{exitCode:0,output:'MUST NOT RUN'}};
  return true;
 };
 engine.files=new FileAccess(root,host);await engine.files.setRoots(['/fixture-authorized']);engine.commands=new CommandAccess(engine.files,host);
 engine.codexTasks={tools:()=>[{name:'codex_task',description:'PUBLIC fixture',parameters:{type:'object',properties:{}},execute:async()=>{codex++;return{content:[]}}}]};
 engine.desktop=new FullComputerUse(root,host,()=>({start:async()=>{},close:async()=>{},call:async name=>{
  if(name==='get_window_state'){reads++;return{content:[{type:'text',text:'PUBLIC fresh tree'}],structuredContent:{snapshot_id:'s00000002'}}}
  actions++;return actions===1?{isError:true,content:[{type:'text',text:'PUBLIC find mismatch'}],structuredContent:{ok:false,total:1,executed:1,failed_step:0,steps:[{index:0,tool:'click',phase:'find',code:'ambiguous',ok:false}]}}:{content:[{type:'text',text:'PUBLIC corrected action returned'}]};
 }}));engine.desktop.audit=async()=>{};t.after(()=>engine.desktop.closeControl());
 const calls=[
  ['desktop_call',{name:'run_steps',arguments:{steps:[{click:{pid:42,window_id:7,role:'link',name:'PUBLIC'}}]},goal:'PUBLIC'}],
  ['run_command',{command:'MUST NOT RUN',cwd:'/fixture-authorized',reason:'PUBLIC'}],
  ['codex_task',{}],
  ['desktop_call',{name:'get_window_state',arguments:{pid:42,window_id:7},goal:'PUBLIC'}],
  ['desktop_call',{name:'run_steps',arguments:{steps:[{click:{pid:42,window_id:7,role:'link',name:'PUBLIC',nth:1}}]},goal:'PUBLIC'}],
  ['report_task_state',{state:'completed',reason:'PUBLIC isolated task finished'}],
 ];
 const provider=createServer(async(req,res)=>{
  for await(const _ of req){}const current=calls[phase++];
  const delta=current?{role:'assistant',tool_calls:[{index:0,id:'fixture-'+phase,type:'function',function:{name:current[0],arguments:JSON.stringify(current[1])}}]}:{role:'assistant',content:'PUBLIC complete'};
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason:current?'tool_calls':'stop'}]})}\n\ndata: [DONE]\n\n`);
 });await new Promise(r=>provider.listen(0,'127.0.0.1',r));t.after(()=>{provider.closeAllConnections();provider.close()});
 const config={provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${provider.address().port}/v1`};
 assert.match(await engine.run(config,'PUBLIC_KEY','PUBLIC fixture goal'),/PUBLIC complete/);
 assert.equal(commands,0);assert.equal(codex,0);assert.equal(actions,2);assert.equal(reads,1);assert.equal(engine.desktop.state().phase,'ready');
});
