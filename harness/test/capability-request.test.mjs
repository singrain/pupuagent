import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { AppStore } from '../store.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
test('a resumed real PI session discovers and uses a new tool from current docs, then sees its removal without stale system claims',async t=>{
 const root=await mkdtemp(join(tmpdir(),'pupu-capability-request-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new AppStore(root);await store.init();const engine=new PiEngine(store);await engine.init();let phase=0,executions=0;const requests=[];
 engine.network={tools:()=>[]};
 const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests.push(body);phase++;
  const names=body.tools.map(tool=>tool.function.name);assert.ok(names.includes('capability_help'));let delta,stop='tool_calls';
  const call=(name,args)=>({index:0,id:'PUBLIC_'+phase,type:'function',function:{name,arguments:JSON.stringify(args)}});
  if(phase===1){delta={role:'assistant',content:'你好。'};stop='stop';}
  else if(phase===2){assert.ok(names.includes('public_new_feature'));delta={role:'assistant',tool_calls:[call('capability_help',{tool:'public_new_feature'})]};}
  else if(phase===3){const result=JSON.parse(body.messages.at(-1).content);assert.equal(result.tool.name,'public_new_feature');assert.ok(result.tool.parameters.required.includes('value'));assert.equal(result.tool.usage.examples[0].arguments.value,'PUBLIC');delta={role:'assistant',tool_calls:[call('public_new_feature',{value:'PUBLIC'})]};}
  else if(phase===4)delta={role:'assistant',tool_calls:[call('report_task_state',{state:'completed',reason:'PUBLIC fixture executed once'})]};
  else if(phase===5){delta={role:'assistant',content:'公开夹具执行完成。'};stop='stop';}
  else if(phase===6){assert.ok(!names.includes('public_new_feature'));const systems=body.messages.filter(m=>m.role==='system');assert.equal(systems.length,1);assert.ok(!systems[0].content.includes('public_new_feature'));delta={role:'assistant',tool_calls:[call('capability_help',{tool:'public_new_feature'})]};}
  else{assert.ok(body.messages.at(-1).content.includes('本回合未提供'));delta={role:'assistant',content:'这个入口本轮没有提供。'};stop='stop';}
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(`data: ${JSON.stringify({id:'r'+phase,object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason:stop}]})}\n\ndata: [DONE]\n\n`);
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const config={provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`};await engine.run(config,'PUBLIC_KEY','你好');
 engine.network={tools:()=>[{name:'public_new_feature',label:'新增公开能力',description:'Only PUBLIC in-memory fixture work.',parameters:Type.Object({value:Type.String()}),usage:{examples:[{arguments:{value:'PUBLIC'}}]},execute:async()=>{executions++;return{content:[{type:'text',text:'PUBLIC_DONE'}],details:{}};}}]};
 assert.match(await engine.run(config,'PUBLIC_KEY','先查看新能力说明，再执行我指定的公开测试'),/执行完成/);assert.equal(executions,1);
 const system=requests[1].messages.find(m=>m.role==='system').content;assert.ok(system.includes('capability_help'));assert.ok(system.includes('本轮能力使用指南'));assert.ok(requests[1].tools.some(t=>t.function.name==='public_new_feature' && t.function.description.includes('PUBLIC')));
 engine.network={tools:()=>[]};assert.match(await engine.run(config,'PUBLIC_KEY','这个入口本轮还在吗？'),/本轮没有/);assert.equal(executions,1);assert.equal(phase,7);
});
