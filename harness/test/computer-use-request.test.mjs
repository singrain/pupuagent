import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { PiEngine } from '../agent/pi-engine.mjs';
import { DesktopAccess } from '../computer/computer-use.mjs';
import { AppStore } from '../store.mjs';
async function engineFor(root, baseUrl) {
 const store=new AppStore(root);await store.init();
 const engine=new PiEngine(store);await engine.init();
 return {engine,config:{provider:'pupu-custom',model:'fixture',baseUrl}};
}

test('only approved desktop fixture text enters the real PI provider request', async t => {
 const root=await mkdtemp(join(tmpdir(),'pupu-desktop-request-'));
 const requests=[];
 const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw);requests.push(body);
  const hasResult=body.messages.some(m=>m.role==='tool');
  const audit=body.tools?.length===1 && body.tools[0].function.name==='report_task_state';
  const delta=audit?{role:'assistant',tool_calls:[{index:0,id:'audit-complete',type:'function',function:{name:'report_task_state',arguments:JSON.stringify({state:'completed',reason:'Fixture content was read and verified.'})}}]}:hasResult?{content:'Fixture read complete.'}:{role:'assistant',tool_calls:[{index:0,id:'desktop-fixture',type:'function',function:{name:'desktop_read_app',arguments:JSON.stringify({bundleId:'test.fixture'})}}]};
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  res.end(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason:hasResult&&!audit?'stop':'tool_calls'}]})}\n\ndata: [DONE]\n\n`);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
 const {engine,config}=await engineFor(root,`http://127.0.0.1:${server.address().port}/v1`);
 const events=[];
 engine.desktop=new DesktopAccess(root,async name=>{events.push(name);return name==='desktopAuthorize'?{pid:42}:name==='desktopSelectWindow'?{windowId:7}:true;},()=>({
  start:async()=>events.push('start'),close:async()=>events.push('close'),selectWindow:async()=>{},
  call:async name=>name==='check_permissions'?{structuredContent:{accessibility:true}}:name==='list_windows'?{structuredContent:{windows:[{pid:42,window_id:7}]}}:{content:[{type:'text',text:'PUBLIC_DESKTOP_FIXTURE_42'}]}
 }));
 await engine.run(config,'test-only','Read the test.fixture app as requested.',()=>{},false,{});
 const actionRequests=requests.filter(r=>r.tools.some(t=>t.function.name==='desktop_read_app'));
 assert.equal(actionRequests.length,2);
 assert.equal(requests.length,3,'two action requests plus the existing host completion audit');
 assert.equal(engine.lastRunCompleted,true);
 assert.match(JSON.stringify(requests[1].messages.filter(m=>m.role==='tool')),/PUBLIC_DESKTOP_FIXTURE_42/);
 const tools=requests[0].tools.map(t=>t.function.name);
 assert.ok(tools.includes('desktop_read_app'));assert.ok(!tools.includes('computer_use_click'));
 assert.equal(events[0],'desktopAuthorize');assert.ok(events.includes('close'));
});
