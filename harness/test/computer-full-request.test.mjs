import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PiEngine } from '../agent/pi-engine.mjs';
import { AppStore } from '../store.mjs';
import { FullComputerUse } from '../computer/computer-full.mjs';
import { FileAccess } from '../store/files.mjs';

test('real PI discovers the upstream launch schema, opens an authorized path through the generic confirmed channel and closes it', async t => {
 const root=await mkdtemp(join(tmpdir(),'pupu-full-request-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const workspace=join(root,'public-folder');await mkdir(workspace);
 const store=new AppStore(root);await store.init();const engine=new PiEngine(store);await engine.init();
 engine.files=new FileAccess(join(root,'private'));await engine.files.setRoots([workspace]);
 const events=[];let phase=0;
 engine.desktop=new FullComputerUse(root,async(name,args)=>{events.push({name,args});return name==='desktopConfirmTool'?{approved:true,targets:[]}:true;},()=>({start:async()=>events.push({name:'start'}),close:async()=>events.push({name:'close'}),call:async(name,args)=>{events.push({name:'dispatch',tool:name,args});return{content:[{type:'text',text:'PUBLIC_FOLDER_WINDOW_OPENED'}]};}}));
 const server=createServer(async(req,res)=>{
  let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);phase++;
  assert.ok(body.tools.some(t=>t.function.name==='desktop_tools'));assert.ok(body.tools.some(t=>t.function.name==='desktop_call'));
  let delta,stop='tool_calls';const call=(name,args)=>({index:0,id:'phase-'+phase,type:'function',function:{name,arguments:JSON.stringify(args)}});
  if(phase===1)delta={role:'assistant',tool_calls:[call('desktop_tools',{name:'launch_app'})]};
  else if(phase===2){assert.ok(body.messages.some(m=>m.role==='tool'&&JSON.stringify(m.content).includes('urls')));delta={role:'assistant',tool_calls:[call('desktop_call',{name:'launch_app',arguments:{bundle_id:'com.apple.finder',urls:[workspace]},goal:'打开用户已授权的公开测试文件夹'})]};}
  else if(phase===3)delta={role:'assistant',tool_calls:[call('report_task_state',{state:'completed',reason:'public fixture returned and action was dispatched once'})]};
  else {delta={role:'assistant',content:'公开测试目录打开请求已返回。'};stop='stop';}
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(`data: ${JSON.stringify({id:'r'+phase,object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason:stop}]})}\n\ndata: [DONE]\n\n`);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const result=await engine.run({provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`},'fixture-only','打开指定公开文件夹');
 assert.match(result,/请求已返回/);assert.equal(phase,4);
 assert.equal(events.filter(e=>e.name==='desktopConfirmTool').length,1);
 assert.deepEqual(events.find(e=>e.name==='dispatch').args.urls,[workspace]);
 assert.equal(events.filter(e=>e.name==='dispatch').length,1);assert.ok(events.some(e=>e.name==='close'));
});
