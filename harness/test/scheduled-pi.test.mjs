import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../store.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
import { FileAccess } from '../store/files.mjs';
import { CommandAccess } from '../tool/commands.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { ScheduledExecution, scheduledContext, digest } from '../scheduler/scheduled-execution.mjs';
test('real PI loop exits on deferred approval, leaves foreground usable, resumes the same task without repeating effect',async t=>{
 const root=await mkdtemp(join(tmpdir(),'pupu-scheduled-pi-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new AppStore(root);await store.init();const engine=new PiEngine(store);await engine.init();engine.network={tools:()=>[]};
 let effects=0,phase=0,counter=0;const toolsSeen=[];
 const host=async(method,args)=>{
  const invoke=async(method,args)=>{
   if(method==='fileOp')return args.op==='stat'?{directory:true}:args.path;
   if(method==='runCommand'){
    if(!args._taskDecision)return{taskDeferred:{scopeKey:digest('fixture-command'),title:'PUBLIC',detail:'PUBLIC',windows:[],canTrust:false}};
    effects++;return{exitCode:0,output:'fixture-effect'};
   }
   return true;
  };
  const runtime=scheduledContext.getStore();return runtime?runtime.host(method,args,invoke):invoke(method,args);
 };
 engine.files=new FileAccess(root,host);await engine.files.setRoots(['/fixture-authorized']);engine.commands=new CommandAccess(engine.files,host);
 engine.desktop={beginRun(){},closeControl:async()=>{},tools:()=>[{name:'desktop_fixture',description:'Only fixture',parameters:{type:'object',properties:{}},execute:async()=>({content:[],details:{}})}]};
 const scheduler=new Scheduler(root);await scheduler.init();engine.scheduler=scheduler;
 const task=await scheduler.create({kind:'action',title:'fixture',text:'TASK_FIXTURE',dueAt:new Date().toISOString()},{sessionId:'fixture-origin'});task.status='running';
 const provider=createServer(async(req,res)=>{
  let raw='';for await(const b of req)raw+=b;const body=JSON.parse(raw);toolsSeen.push(body.tools.map(x=>x.function.name));
  const lastUser=body.messages.filter(x=>x.role==='user').at(-1)?.content;
  const plain=typeof lastUser==='string'?lastUser:JSON.stringify(lastUser);
  let delta,stop='tool_calls';counter++;
  const call=(name,args)=>({index:0,id:'fixture-'+counter,type:'function',function:{name,arguments:JSON.stringify(args)}});
  if(plain.includes('FREE_LANE')){delta={role:'assistant',content:'Lane open.'};stop='stop';}
  else if(phase<2){phase++;delta={role:'assistant',tool_calls:[call('run_command',{command:'fixture-only',cwd:'/fixture-authorized',reason:'PUBLIC fixture'})]};}
  else if(phase===2){phase++;delta={role:'assistant',tool_calls:[call('report_task_state',{state:'completed',reason:'isolated effect returned once'})]};}
  else {delta={role:'assistant',content:'Fixture completed.'};stop='stop';}
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason:stop}]})}\n\ndata: [DONE]\n\n`);
 });await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));t.after(()=>{provider.closeAllConnections();provider.close()});
 const config={provider:'pupu-custom',model:'fixture',baseUrl:`http://127.0.0.1:${provider.address().port}/v1`};
 const run=async()=>{const runtime=new ScheduledExecution(task,()=>scheduler.save());try{return await scheduledContext.run(runtime,()=>engine.run(config,'PUBLIC_KEY',runtime.prompt(),()=>{},false,{taskId:task.id,taskRuntime:runtime}))}finally{await runtime.finishSlice()}};
 await assert.rejects(run(),/WAITING_APPROVAL/);assert.equal(effects,0);assert.equal(engine.session,null);
 assert.ok(toolsSeen[0].includes('desktop_fixture'));assert.ok(!toolsSeen[0].includes('remember_fact'));assert.ok(!toolsSeen[0].includes('schedule_task'));
 assert.match(await engine.run(config,'PUBLIC_KEY','FREE_LANE'),/Lane open/);
 const p=task.execution.pending;task.status='waiting_approval';await scheduler.decision({taskId:task.id,approvalId:p.id,version:p.version,approved:true});
 assert.match(await run(),/Fixture completed/);assert.equal(effects,1);assert.ok(task.execution.requests>=4);
});
test('a task flag or forged runtime cannot introduce desktop tools or memory writes',async t=>{
 const root=await mkdtemp(join(tmpdir(),'pupu-task-scope-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new AppStore(root);await store.init();const engine=new PiEngine(store);engine.network={tools:()=>[]};engine.search={tools:()=>[]};
 engine.desktop={tools:()=>[{name:'desktop_fixture',parameters:{type:'object',properties:{}},execute:async()=>{}}]};
 const foreground=engine.collectTools({});assert.ok(foreground.some(x=>x.name==='desktop_fixture'));
 for(const options of [{taskId:'forged'},{taskId:'forged',taskRuntime:{task:{id:'forged'}}},{notification:true},{repairWorkspace:'/fixture'}]){
  const names=engine.collectTools({}, {options}).map(x=>x.name);assert.ok(!names.includes('desktop_fixture'));if(options.taskId)assert.ok(!names.includes('remember_fact'));
 }
 const task={id:'scheduled-fixture',text:'PUBLIC',kind:'action',dueAt:new Date().toISOString()};
 const runtime=new ScheduledExecution(task,async()=>{});
 const scoped=scheduledContext.run(runtime,()=>engine.collectTools({}, {options:{taskId:task.id,taskRuntime:runtime},codexTools:['codex_task','codex_task_cancel','codex_task_status'].map(name=>({name}))})).map(t=>t.name);
 assert.ok(scoped.includes('desktop_fixture'));assert.ok(scoped.includes('codex_task_status'));assert.ok(!scoped.includes('codex_task'));assert.ok(!scoped.includes('codex_task_cancel'));assert.ok(!scoped.includes('edit_memory'));
 await assert.rejects(engine.run({},'PUBLIC','PUBLIC',()=>{},false,{taskId:'forged',taskRuntime:{}}),/INVALID_TASK_CONTEXT/);
});

for (const scenario of ['weather', 'alternate', 'all denied', 'empty', 'blocked', 'verified', 'linux outage', 'linux forbidden', 'mcp alternate', 'mcp denied', 'mcp write']) {
  test('scheduled lookup through PI and scheduler: ' + scenario, async t => {
    const root = await mkdtemp(join(tmpdir(), 'pupu-query-'));
    t.after(() => rm(root, {recursive:true, force:true}));
    const store = new AppStore(root);
    await store.init();
    const engine = new PiEngine(store);
    await engine.init();
    const reads = [];
    const item = { name:'mcp__news__search_stories', scheduledQuery:scenario !== 'mcp write' };
    if (scenario.startsWith('mcp')) engine.mcp = {
      tools:()=>[item],
      callTool:async()=>({isError:true,content:[{type:'text',text:'upstream failed'}]}),
    };
    engine.network.weather = async () => ({city:'邵阳', temperature:0.7});
    engine.network.read = async url => {
      reads.push(url);
      if (scenario === 'linux outage') throw Error('网页返回 HTTP 503');
      if (scenario === 'empty') return {body:'   ', type:'text/plain'};
      if (url.includes('denied')) throw new Error('网页返回 HTTP 403');
      return {body:'News from alternate source',type:'text/plain'};
    };
    let step = 0;
    const provider = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const audit = body.tools?.length === 1 && body.tools[0].function.name === 'report_task_state';
      const call = (name, args) => ({role:'assistant', tool_calls:[{index:0, id:'call'+step, type:'function',
        function:{name, arguments:JSON.stringify(args)}}]});
      let delta;
      if (audit) delta = scenario === 'verified' ? call('report_task_state', {state:'completed',reason:'source checked'})
        : scenario === 'blocked' ? call('report_task_state', {state:'blocked',reason:'waiting for input'})
        : {role:'assistant', content:'invalid audit'};
      else if (++step === 1 && scenario.startsWith('mcp')) delta = call(item.name,{});
      else if (step === 1) delta = ['weather','blocked'].includes(scenario)
        ? call('weather_query',{city:'邵阳'}) : call('web_read',{url:'https://denied.example/'});
      else if (step === 2 && ['alternate', 'verified', 'mcp alternate'].includes(scenario)) delta = call('web_read',{url:'https://alternate.example/'});
      else delta = {role:'assistant',content:scenario === 'weather' ? '邵阳 0.7°C' : 'News reply'};
      const choices = [{index:0,delta,finish_reason:delta.tool_calls ? 'tool_calls' : 'stop'}];
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices})+'\n\ndata: [DONE]\n\n');
    });
    await new Promise(resolve => provider.listen(0,'127.0.0.1',resolve));
    t.after(() => {provider.closeAllConnections();provider.close()});
    const config = {provider:'pupu-custom', model:'fixture', baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1'};
    const scheduler = new Scheduler(root,{headless:scenario.startsWith('linux'),execute:async task => {
      const runtime = new ScheduledExecution(task, () => scheduler.save());
      try {
        return await scheduledContext.run(runtime, () => engine.run(config,'PUBLIC_KEY',runtime.prompt(),()=>{},false,
          {taskId:task.id, taskRuntime:runtime}));
      } finally {
        task.toolErrors = engine.lastRunToolErrors;
        await runtime.finishSlice();
      }
    }});
    await scheduler.init();
    const task = await scheduler.create({kind:'action', title:'lookup', text:'query '+scenario, dueAt:new Date().toISOString(),
      repeatMinutes:1440},{sessionId:'origin'});
    Object.assign(task,{lastRunStatus:'failed', lastError:{code:'AUTH'},execution:{stopped:true,records:{},actionScopes:{}}});
    await scheduler.runDue();
    if (scenario === 'mcp write') {
      assert.equal(task.status,'needs_verification');
      assert.equal(scheduler.events.length,1);
      assert.equal(scheduler.events[0].completed,false);
      assert.match(task.result,/upstream failed/);
      return;
    }
    if (scenario.startsWith('mcp')) assert.equal(task.toolErrors[0].tool,item.name);
    if (scenario === 'linux outage') {
      assert.equal(task.lastRunStatus,'retrying',task.result);
      assert.equal(task.lastError.code,'QUERY');
      assert.equal(scheduler.events.length,0);
    } else if (['all denied', 'empty', 'blocked', 'linux forbidden', 'mcp denied'].includes(scenario)) {
      assert.equal(task.lastRunStatus,'failed',task.result);
      assert.equal(task.lastError.code,scenario === 'blocked' ? 'EXECUTION' : 'QUERY',task.result);
      assert.doesNotMatch(task.result,/认证失败|News reply/);
    } else {
      assert.equal(task.lastRunStatus,'completed',task.result);
      assert.equal(task.lastError,undefined);
      assert.match(task.result,scenario === 'verified' ? /已完成/ : /未通过最终核验/);
      assert.match(task.result,scenario === 'weather' ? /邵阳 0.7°C/ : /News reply/);
      if (scenario === 'alternate') {
        assert.equal(reads.length,2);
        assert.match(task.toolErrors[0].message,/403/);
      }
    }
  });
}

for (const verdict of ['completed','length','blocked']) {
  test('scheduled write retries only a truncated audit before WeChat delivery: '+verdict, async t => {
    const root = await mkdtemp(join(tmpdir(),'pupu-audit-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const store = new AppStore(root);
    await store.init();
    const engine = new PiEngine(store);
    await engine.init();
    const writes = [], messages = [], audits = [];
    const tool = {name:'mcp__fixture__write',scheduledQuery:false};
    engine.mcp = {tools:()=>[tool],callTool:async (_,args)=>{
      writes.push(args.path);
      return {content:[{type:'text',text:'Saved '+args.path}]};
    }};
    let step = 0;
    const provider = createServer(async (req,res)=>{
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const call = (name,args)=>({role:'assistant',tool_calls:[{index:0,id:'call'+step,type:'function',
        function:{name,arguments:JSON.stringify(args)}}]});
      let delta, truncated = false;
      if (body.tools?.length === 1 && body.tools[0].function.name === 'report_task_state') {
        audits.push(body);
        truncated = audits.length === 1 || verdict === 'length';
        delta = truncated ? {role:'assistant',reasoning_content:'checking'}
          : call('report_task_state',{state:verdict,reason:'fixture'});
      } else {
        step++;
        delta = step <= 2 ? call(tool.name,{path:step === 1 ? 'data.json' : 'data.js'})
          : {role:'assistant',content:'Daily digest'};
      }
      const choices = [{index:0,delta,finish_reason:truncated ? 'length' : delta.tool_calls ? 'tool_calls' : 'stop'}];
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices})+'\n\ndata: [DONE]\n\n');
    });
    await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
    t.after(()=>{provider.closeAllConnections();provider.close()});
    const config = {provider:'pupu-custom',model:'fixture',baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1'};
    const scheduler = new Scheduler(root,{headless:true,sendToChat:async msg=>{messages.push(msg);return {ok:true}},
      execute:async task=>{
        const runtime = new ScheduledExecution(task,()=>scheduler.save());
        try {
          return await scheduledContext.run(runtime,()=>engine.run(config,'PUBLIC_KEY',runtime.prompt(),()=>{},false,
            {taskId:task.id,taskRuntime:runtime}));
        } finally { await runtime.finishSlice(); }
      }});
    await scheduler.init();
    const task = await scheduler.create({kind:'action',title:'Daily',text:'Save both files and return digest',
      dueAt:new Date().toISOString(),repeatMinutes:1440},{sessionId:'origin'});
    task.target = {channelId:'weixin',chatKey:'fixture',chatType:'single'};
    await scheduler.runDue();
    assert.deepEqual(writes,['data.json','data.js']);
    assert.equal(step,3);
    assert.deepEqual(audits.map(b=>b.max_tokens ?? b.max_completion_tokens),[4096,8192]);
    assert.match(JSON.stringify(audits[0].messages),/绑定渠道/);
    assert.equal(task.lastRunStatus,verdict === 'completed' ? 'completed' : 'failed');
    assert.equal(messages.length,verdict === 'completed' ? 1 : 0);
    if (messages.length) assert.match(messages[0].content,/Daily digest/);
  });
}
