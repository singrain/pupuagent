import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { AppStore, writeJson } from '../store.mjs';
import { FileAccess } from '../store/files.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';

const usage = input => ({ input, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: input + 1,
  cost: {input:0,output:0,cacheRead:0,cacheWrite:0,total:0} });
function stream(res, text, calls, input = 1000, finish = 'stop') {
  res.writeHead(200, {'Content-Type':'text/event-stream'});
  res.end(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'deepseek-v4.1-flash',
    choices:[{index:0,delta:calls ? {role:'assistant',tool_calls:calls} : {role:'assistant',content:text},finish_reason:calls?'tool_calls':finish}],
    usage:{prompt_tokens:input,completion_tokens:1,total_tokens:input+1}})}\n\ndata: [DONE]\n\n`);
}
async function fixture(t, {above = true, failSummary = false, cancelSummary = false, truncatedSummary = false, grow = false, withFile = false} = {}) {
  const root = await mkdtemp(join(tmpdir(),'pupu-early-compact-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace = join(root, 'workspace'); await mkdir(workspace, { recursive: true });
  // The file to re-read after compaction: short but recognisable.
  await writeFile(join(workspace, 'note.dart'), 'class Note {\n  final String text;\n}\n');
  const store = new AppStore(root); await store.init();
  const manager = SessionManager.create(root,join(root,'sessions'));
  for(let i=0;i<(above?20:4);i++) {
    manager.appendMessage({role:'user',content:`older-${i}: ${i===0?"OLDER_REQUIREMENT_FIXTURE":""} `+'OLD_FIXTURE_FILLER '.repeat(2000),timestamp:Date.now()});
    manager.appendMessage({role:'assistant',content:[{type:'text',text:`old-ack-${i}`}],api:'openai-completions',provider:'pupu-custom',model:'deepseek-v4.1-flash',stopReason:'stop',usage:usage(1000),timestamp:Date.now()});
  }
  if (withFile) {
    // The real tool name is file_read. PI's fileOps only knows `read`, so this
    // also verifies the working set comes from our own scan.
    manager.appendMessage({role:'assistant',content:[{type:'text',text:'先看一下'},{type:'toolCall',id:'read-note',name:'file_read',arguments:{path:'note.dart'}}],api:'openai-completions',provider:'pupu-custom',model:'deepseek-v4.1-flash',stopReason:'tool_calls',usage:usage(1000),timestamp:Date.now()});
    manager.appendMessage({role:'toolResult',content:[{type:'text',text:'class Note { final String text; }'}],timestamp:Date.now()});
  }
  manager.appendMessage({role:'user',content:'PINNED_REQUIREMENT_FIXTURE: preserve this requirement and never repeat completed steps',timestamp:Date.now()});
  manager.appendMessage({role:'assistant',content:[{type:'text',text:'ready for the next step'}],api:'openai-completions',provider:'pupu-custom',model:'deepseek-v4.1-flash',stopReason:'stop',usage:usage(above?620000:60000),timestamp:Date.now()});
  const file=manager.getSessionFile(); const original=await readFile(file,'utf8');
  await writeJson(join(root,'active-session.json'),{path:file});
  const engine = new PiEngine(store); await engine.init();
  const access = new FileAccess(join(root, 'app')); await mkdir(join(root, 'app'), { recursive: true });
  await access.setRoots([workspace]);
  engine.files = access;
  let executions=0, normal=0; const requests=[];
  engine.network={tools:()=>[{name:'grow_fixture',label:'Fixture',description:'Only in-memory data',parameters:{type:'object',properties:{}},execute:async()=>{
    executions++;return {content:[{type:'text',text:'TOOL_FIXTURE_FILLER '.repeat(32000)}],details:{}};
  }}]};
  const server=createServer(async(req,res)=>{
    let raw='';for await(const c of req)raw+=c;
    const body=JSON.parse(raw);const summary=JSON.stringify(body.messages).includes('<conversation>') || JSON.stringify(body.messages).includes('## Context Needed to Continue');
    const audit=JSON.stringify(body).includes('只读收尾检查器');
    requests.push({summary,audit,body});
    if(audit){stream(res,null,[{index:0,id:'audit-state',type:'function',function:{name:'report_task_state',arguments:JSON.stringify({state:'completed',reason:'fixture complete'})}}]);return;}
    if(summary){
      if(cancelSummary){void engine.abort();res.destroy();return;}
      if(failSummary){res.writeHead(401,{'Content-Type':'application/json'});res.end('{"error":{"message":"fixture summary failure"}}');return;}
      stream(res,'## Goal\nOLDER_REQUIREMENT_FIXTURE\n## Progress\nKeep all unfinished fixture steps.',null,1000,truncatedSummary?'length':'stop');return;
    }
    if(grow && normal++===0){
      stream(res,null,[{index:0,id:'fixture-step',type:'function',function:{name:'grow_fixture',arguments:'{}'}},
        {index:1,id:'fixture-state',type:'function',function:{name:'report_task_state',arguments:JSON.stringify({state:'completed',reason:'fixture step finished'})}}],620000);return;
    }
    stream(res,'CURRENT_FIXTURE_RESULT');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();server.close();});
  const config={provider:'pupu-custom',model:'deepseek-v4.1-flash',baseUrl:'https://opencode.ai/zen/go/v1'};
  const resolve=engine.model.bind(engine);
  engine.model=async(...args)=>({...await resolve(...args),baseUrl:`http://127.0.0.1:${server.address().port}/v1`});
  let reply,error;
  try {reply=await engine.run(config,'fixture-key','Continue the fixture requirement',()=>{});}catch(e){error=e;}
  const entries=(await readFile(file,'utf8')).trim().split('\n').map(JSON.parse);
  return {reply,error,requests,entries,original,file,engine,config,executions,root};
}
test('real PI compacts above 600K, keeps history/session and exposes no summary as chat',async t=>{
  const r=await fixture(t);
  assert.equal(r.error,undefined);assert.equal(r.reply,'CURRENT_FIXTURE_RESULT');
  assert.equal(r.requests[0].summary,true);assert.equal(r.requests[1].summary,false);
  assert.ok(JSON.stringify(r.requests[0].body).includes('OLDER_REQUIREMENT_FIXTURE'));
  assert.ok(JSON.stringify(r.requests[1].body).includes('PINNED_REQUIREMENT_FIXTURE'));
  assert.ok(JSON.stringify(r.requests[1].body).includes('OLDER_REQUIREMENT_FIXTURE'));
  assert.ok(r.entries.some(e=>e.type==='compaction'));
  assert.ok((await readFile(r.file,'utf8')).startsWith(r.original),'raw history remains intact');
  assert.equal(JSON.parse(await readFile(join(r.root,'active-session.json'),'utf8')).path,r.file);
  assert.equal(r.requests[0].body.max_tokens??r.requests[0].body.max_completion_tokens,16384);
  assert.equal(r.requests[1].body.max_tokens??r.requests[1].body.max_completion_tokens,16384);
  assert.equal(r.engine.runtimeInfo(r.config).contextWindow,1000000);
});
test('PI compacts between healthy tool steps without repeating the completed tool',async t=>{
  const r=await fixture(t,{above:false,grow:true});
  assert.equal(r.error,undefined);assert.equal(r.executions,1);assert.equal(r.reply,'CURRENT_FIXTURE_RESULT');
  assert.deepEqual(r.requests.filter(x=>!x.audit).map(x=>x.summary),[false,true,true,false]);
  assert.equal(r.requests[1].body.max_tokens??r.requests[1].body.max_completion_tokens,16384);
  assert.equal(r.requests[3].body.max_tokens??r.requests[3].body.max_completion_tokens,16384);
});
test('failed summary never writes a compaction or deletes prior messages',async t=>{
  const r=await fixture(t,{failSummary:true});
  assert.ok(!r.entries.some(e=>e.type==='compaction'));
  assert.ok((await readFile(r.file,'utf8')).startsWith(r.original));
  assert.equal(r.executions,0);
});
test('cancelling compaction retains original session without starting a tool',async t=>{
  const r=await fixture(t,{cancelSummary:true});
  assert.ok(r.error);assert.equal(r.executions,0);
  assert.ok(!r.entries.some(e=>e.type==='compaction'));
  assert.ok((await readFile(r.file,'utf8')).startsWith(r.original));
});

test('length-truncated summary is rejected and original history is preserved',async t=>{
  const r=await fixture(t,{truncatedSummary:true});
  assert.ok(!r.entries.some(e=>e.type==='compaction'));
  assert.ok((await readFile(r.file,'utf8')).startsWith(r.original));
  assert.equal(r.executions,0);
});

test('a compaction re-reads the file that was being edited',async t=>{
  const r=await fixture(t,{withFile:true});
  assert.equal(r.error,undefined);
  assert.ok(r.entries.some(e=>e.type==='compaction'),'压缩必须真的发生，否则这条测不到东西');
  const later=r.requests.filter(x=>!x.summary&&!x.audit).pop();
  const system=JSON.stringify(later.body.messages[0]);
  assert.match(system,/压缩前正在看的文件/);
  assert.match(system,/note\.dart/);
  assert.match(system,/class Note/);
});
