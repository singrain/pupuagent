import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { ScheduledExecution, taskVersion, digest, suspension } from '../scheduler/scheduled-execution.mjs';
import { DesktopControl } from '../computer/desktop-control.mjs';
async function fixture(t) {
 const root = await mkdtemp(join(tmpdir(), 'pupu-task-approval-')); t.after(() => rm(root,{recursive:true,force:true}));
 let clock=Date.now(); const scheduler=new Scheduler(root,{now:()=>clock,execute:async()=>''});await scheduler.init();
 const task=await scheduler.create({kind:'action',title:'fixture',text:'only isolated fixture',dueAt:new Date(clock).toISOString()},{sessionId:'fixture-origin'});
 task.status='running';const save=()=>scheduler.save();const runtime=()=>new ScheduledExecution(task,save,()=>clock,id=>id==='live');
 return {root,scheduler,task,save,runtime,advance:n=>clock+=n};
}
const payload=(key='fixture')=>({scopeKey:digest(key),title:'PUBLIC',detail:'exact immutable fixture scope',windows:[],canTrust:true});
const tool={name:'run_command'};
test('waiting releases scheduler lane and survives restart; duplicate/changed-version approval rejected',async t=>{
 const f=await fixture(t);f.task.status='pending';
 f.scheduler.execute=async task=>{
  const r=f.runtime();try{return await r.tool(tool,'one',{command:'fixture'},()=>r.host('runCommand',{},async()=>({taskDeferred:payload()})))}finally{await r.finishSlice()}
 };
 await f.scheduler.runDue();assert.equal(f.scheduler.running,false);assert.equal(f.task.status,'waiting_approval');
 const s=new Scheduler(f.root);await s.init();assert.equal(s.tasks[0].status,'waiting_approval');
 const p=f.task.execution.pending;const decision={taskId:f.task.id,approvalId:p.id,version:p.version,approved:true};
 await f.scheduler.decision(decision);await assert.rejects(f.scheduler.decision(decision),/EXPIRED/);
 f.task.status='waiting_approval';f.task.text='changed after approval';await assert.rejects(f.scheduler.decision(decision),/EXPIRED/);
});
test('approval is bound to selected device, offered windows and trust scope; revoked device cannot dispatch',async t=>{
 const f=await fixture(t),r=f.runtime();await assert.rejects(r.host('desktopSelectWindow',{},async()=>({taskDeferred:{...payload(),windows:[{windowId:7}]}})));
 f.task.status='waiting_approval';const p=f.task.execution.pending;const d={taskId:f.task.id,approvalId:p.id,version:p.version,approved:true,windowId:7};
 await assert.rejects(f.scheduler.decision(d,'live'),/NOT_BOUND/);await f.scheduler.bindDevice(f.task.id,'revoked');
 await assert.rejects(f.scheduler.decision({...d,windowId:8},'revoked'),/INVALID/);await f.scheduler.decision(d,'revoked');
 const r2=f.runtime();await assert.rejects(r2.host('desktopSelectWindow',{},async()=>({taskDeferred:payload()})),/WAITING_APPROVAL/);
});
test('Mac approval dispatches once, completed journal survives restart, unknown action never retries via commands or Codex',async t=>{
 const f=await fixture(t);let effects=0;
 const dispatch=async(_method,args)=>args._taskDecision? (++effects,{ok:true}):{taskDeferred:payload()};
 let r=f.runtime();await assert.rejects(r.tool(tool,'first',{command:'fixture'},()=>r.host('runCommand',{},dispatch)));
 f.task.status='waiting_approval';let p=f.task.execution.pending;await f.scheduler.decision({taskId:f.task.id,approvalId:p.id,version:p.version,approved:true});
 r=f.runtime();const result=await r.tool(tool,'second',{command:'fixture'},()=>r.host('runCommand',{},dispatch));assert.equal(result.ok,true);assert.equal(effects,1);
 r=f.runtime();const cached=await r.tool(tool,'new-id',{command:'fixture'},()=>{throw Error('must not run')});assert.equal(cached.details.taskReplayPrevented,true);assert.equal(effects,1);
 await assert.rejects(r.tool({name:'desktop_control_step'},'semantic-new-id',{controlId:'new',action:'click'},()=>r.host('desktopConfirmAction',{},async()=>({taskDeferred:{...payload(),alreadyApproved:true}}))),/NEEDS_VERIFICATION/);
 await assert.rejects(r.tool({name:'codex_task'},'bypass',{message:'retry'},async()=>{effects++}),/NEEDS_VERIFICATION/);assert.equal(effects,1);
});
test('explicit refusal stops every alternative tool path and cannot be reapproved',async t=>{
 const f=await fixture(t),r=f.runtime();await assert.rejects(r.host('desktopConfirmAction',{},async()=>({taskDeferred:payload()})));
 f.task.status='waiting_approval';const p=f.task.execution.pending;await f.scheduler.decision({taskId:f.task.id,approvalId:p.id,version:p.version,approved:false});
 const next=f.runtime();for(const name of ['run_command','codex_task','desktop_call'])await assert.rejects(next.tool({name},'bypass',{},async()=>{throw Error('executed')}),/CANCELLED/);
 await assert.rejects(f.scheduler.decision({taskId:f.task.id,approvalId:p.id,version:p.version,approved:true}),/EXPIRED/);
});
test('environment waits persist without permissions; an unfinished budget survives slices and a changed due date',async t=>{
 const f=await fixture(t),r=f.runtime();await assert.rejects(r.host('desktopAuthorize',{},async()=>({taskDeferred:{kind:'environment',scopeKey:'screen_locked',reason:'screen_locked'}})),/WAITING_ENVIRONMENT/);
 f.task.status='waiting_environment';await f.scheduler.retryEnvironment(f.task.id);assert.equal(f.task.status,'pending');
 f.advance(800);await r.finishSlice();assert.equal(f.task.execution.spentMs,800);
 const r2=f.runtime();assert.equal(r2.data.spentMs,800);f.task.execution.requests=120;
 f.task.dueAt=new Date(Date.parse(f.task.dueAt)+60000).toISOString();const r3=f.runtime();await assert.rejects(r3.request(),/BUDGET_EXHAUSTED/);
});
test('current driver state is rebuilt after waiting; fresh snapshots precede the approved one-step action',async t=>{
 const f=await fixture(t);const events=[];let generation=0,acted=0;
 const native=async(method,args)=>{
  if(method==='desktopAuthorize')return{pid:42};if(method==='desktopSelectWindow')return{windowId:7};
  if(method==='desktopConfirmAction')return args._taskDecision?true:{taskDeferred:payload('same-window-same-element')};return true;
 };
 const make=r=>{
  const access=new DesktopControl(f.root,(m,a)=>r.host(m,a,native),()=>({start:async()=>{},close:async()=>{},selectWindow:async()=>{},call:async name=>{
   events.push(name);if(name==='check_permissions')return{structuredContent:{accessibility:true}};
   if(name==='list_windows')return{structuredContent:{windows:[{pid:42,window_id:7,title:'fixture'}]}};
   if(name==='get_window_state')return{content:[{type:'text',text:'[1] AXButton fixture [actions=[press]]'}],structuredContent:{snapshot_id:'s'+(++generation).toString(16).padStart(8,'0')}};
   acted++;return{content:[{type:'text',text:'fixture'}],structuredContent:{effect:'confirmed'}};
  }}));access.audit=async()=>{};return access;
 };
 async function slice(r){const access=make(r);const tools=access.tools();try{
  const start=await r.tool(tools.find(x=>x.name==='desktop_begin_control'),'begin',{bundleId:'test.fixture',goal:'fixture'},()=>tools.find(x=>x.name==='desktop_begin_control').execute('begin',{bundleId:'test.fixture',goal:'fixture'}));
  const args={controlId:start.details.controlId,action:'click',elementToken:start.details.snapshotId+':1'};
  return await r.tool(tools.find(x=>x.name==='desktop_control_step'),'action',args,()=>tools.find(x=>x.name==='desktop_control_step').execute('action',args));
 }finally{await access.closeControl().catch(()=>{});await r.finishSlice()}}
 await assert.rejects(slice(f.runtime()),/WAITING_APPROVAL/);assert.equal(acted,0);
 f.task.status='waiting_approval';const p=f.task.execution.pending;await f.scheduler.decision({taskId:f.task.id,approvalId:p.id,version:p.version,approved:true});
 const result=await slice(f.runtime());assert.equal(acted,1);assert.equal(result.details.effect,'confirmed');assert.ok(generation>=3);assert.ok(events.lastIndexOf('get_window_state')>events.lastIndexOf('click'));
});
test('parallel duplicate tools serialize; request budget counts provider requests rather than tool calls',async t=>{
 const f=await fixture(t),r=f.runtime();let effects=0;
 await Promise.all([r.tool(tool,'a',{command:'same'},async()=>{effects++;return{ok:true}}),r.tool(tool,'b',{command:'same'},async()=>{effects++;return{ok:true}})]);
 assert.equal(effects,1);assert.equal(f.task.execution.requests,0);await r.request();assert.equal(f.task.execution.requests,1);
 await r.host('cancelCommand',{},async()=>true);assert.equal(f.task.execution.requests,1);
});
test('native grant revocation changes approval scope; action identity still prevents repeated effects',async t=>{
 const f=await fixture(t),r=f.runtime();let effects=0;
 const actionKey=digest('same-action');
 await r.tool(tool,'a',{command:'first'},()=>r.host('runCommand',{},async(_m,a)=>a._taskDecision?(effects++,{ok:true}):{taskDeferred:{...payload('old-grants'),actionKey,alreadyApproved:true}}));
 const next=f.runtime();await assert.rejects(next.tool(tool,'b',{command:'new-id-changed-args'},()=>next.host('runCommand',{},async()=>({taskDeferred:{...payload('new-grants'),actionKey,alreadyApproved:true}}))),/NEEDS_VERIFICATION/);
 assert.equal(effects,1);
});
test('completion requires verification of the exact target; trivial or unknown observations do not certify success',async t=>{
 const f=await fixture(t),r=f.runtime();await r.effect(42,7);
 await r.verify(42,8,[{element:{selector:{label_contains:'PUBLIC'},value_equals:'done'}}],{status:'satisfied',stable:true});assert.equal(r.data.verification.length,1);
 await r.verify(42,7,[{window:{exists:true}}],{status:'satisfied',stable:true});assert.equal(r.data.verification.length,1);
 await r.verify(42,7,[{element:{selector:{label_contains:'PUBLIC'},value_equals:'done'}}],{status:'unknown',stable:false});assert.equal(r.data.verification.length,1);
 await r.verify(42,7,[{element:{selector:{label_contains:'PUBLIC'},value_equals:'done'}}],{status:'satisfied',stable:true});assert.equal(r.data.verification.length,0);
 await r.effect(42,7);await assert.rejects(r.tool({name:'report_task_state'},'finish',{state:'completed'},async()=>({})),/NEEDS_VERIFICATION/);
});
test('changing a due date alone never resets an active operation quota; opaque scripts reserve their complete allowance',async t=>{
 const f=await fixture(t),r=f.runtime();await r.dispatch(59);await r.finishSlice();
 const next=f.runtime();await next.dispatch();await assert.rejects(next.dispatch(),/BUDGET_EXHAUSTED/);assert.equal(next.data.operations,60);
 f.task.dueAt=new Date(Date.parse(f.task.dueAt)+60000).toISOString();await assert.rejects(f.runtime().dispatch(),/BUDGET_EXHAUSTED/);
});
test('expired consent requires fresh scope; unlock resumes only locked waits and never unknown effects',async t=>{
 const f=await fixture(t);let r=f.runtime();await assert.rejects(r.host('runCommand',{},async()=>({taskDeferred:payload()})));f.task.status='waiting_approval';
 const p=r.data.pending;f.advance(86400001);await assert.rejects(f.scheduler.decision({taskId:f.task.id,approvalId:p.id,version:p.version,approved:true}),/EXPIRED/);
 await f.scheduler.refreshApproval(f.task.id);assert.equal(f.task.status,'pending');assert.equal(f.task.execution.pending,undefined);
 f.task.status='waiting_environment';f.task.execution.pending={reason:'target_unavailable'};await f.scheduler.resumeUnlocked();assert.equal(f.task.status,'waiting_environment');
 f.task.execution.pending.reason='screen_locked';await f.scheduler.resumeUnlocked();assert.equal(f.task.status,'pending');
 f.task.status='needs_verification';f.task.execution.stopped=true;await f.scheduler.resumeUnlocked();assert.equal(f.task.status,'needs_verification');
});
test('crash recovery never trusts an earlier safe checkpoint over a later uncertain dispatch',async t=>{
 const f=await fixture(t),r=f.runtime();f.task.checkpoint={sideEffectStarted:false};r.data.records.fixture={state:'started'};r.data.actionScopes.fixture='authorized';await f.save();
 const s=new Scheduler(f.root);await s.init();assert.equal(s.tasks[0].status,'needs_verification');assert.equal(s.tasks[0].execution.stopped,true);
});
test('pre-dispatch lease expiry permits fresh consent without losing prior action journal or stopping the task',async t=>{
 const f=await fixture(t),r=f.runtime();const error=Object.assign(Error('expired'),{desktop:{reason:'idle_expired',canRenew:true,dispatched:false}});
 const result=await r.tool({name:'desktop_call'},'expired',{name:'click'},async()=>{throw error});assert.equal(result.details.actionPerformed,false);assert.equal(r.halted,null);assert.equal(r.data.stopped,undefined);
 let observed=0;await r.tool({name:'desktop_read_app'},'fresh',{},async()=>{observed++;return{}});assert.equal(observed,1);
});

test('a failed news lookup allows one dashboard write and does not replay it',async t=>{
  const f=await fixture(t), runtime=f.runtime();
  const search={name:'mcp__hackernews__search_stories',scheduledQuery:true};
  const failed=await runtime.tool(search,'1',{},async()=>{throw Error('upstream failed')});
  assert.equal(failed.isError,true);
  const read=await runtime.tool({name:'web_read'},'2',{},async()=>({content:[{type:'text',text:'verified report'}]}));
  let writes=0;
  for (const id of ['3','4']) await runtime.tool({name:'file_write'},id,{body:read.content[0].text},async()=>{
    writes++;
    return {content:[{type:'text',text:'written'}]};
  });
  assert.equal(writes,1);
  assert.deepEqual(Object.values(runtime.data.records).map(v=>v.tool),['file_write']);
});

for (const headless of [false,true]) {
  test('daily writes get fresh budgets after settlement, including restart, headless='+headless, async t=>{
    const f=await fixture(t);
    f.task.status='pending';
    f.task.repeatMinutes=1440;
    f.task.attempts=0;
    // A pre-upgrade Mac can still carry yesterday's confirmed tool result.
    f.task.lastRunStatus='completed';
    f.task.execution={requests:120,records:{old:{state:'returned',tool:'file_write'}}};
    f.task.checkpoint={sideEffectStarted:true};
    await f.save();
    let writes=0;
    for(let day=0;day<10;day++){
      const s=new Scheduler(f.root,{headless,now:f.scheduler.now,execute:async task=>{
        const run=new ScheduledExecution(task,()=>s.save(),s.now);
        try {
          assert.equal(run.data.requests,0);
          assert.equal(run.data.spentMs,0);
          assert.deepEqual(run.data.records,{});
          await run.dispatch(60);
          for(let i=0;i<15;i++) await run.request();
          task.checkpoint={sideEffectStarted:true};
          await run.tool({name:'file_write'},'id',{},async()=>{
            writes++;
            return {content:[{type:'text',text:'saved'}]};
          });
          return 'done';
        } finally { await run.finishSlice(); }
      }});
      await s.init();
      await s.runDue();
      assert.equal(s.tasks[0].lastRunStatus,'completed');
      assert.equal(s.tasks[0].status,'pending');
      assert.equal(writes,day+1);
      f.advance(86400000);
    }
  });
}
test('a pending effect cannot be reported as a completed occurrence',async t=>{
  const f=await fixture(t);
  f.task.status='pending';
  f.task.repeatMinutes=1440;
  const due=f.task.dueAt;
  f.scheduler.execute=async task=>{
    const r=f.runtime();
    r.data.records.example={state:'unknown'};
    await r.finishSlice();
    return 'done';
  };
  await f.scheduler.runDue();
  assert.equal(f.task.status,'needs_verification');
  assert.equal(f.task.dueAt,due);
  assert.equal(f.scheduler.events.length,1);
  assert.equal(f.scheduler.events[0].completed,false);
  assert.match(f.task.result,/未自动重做/);
});

test('waiting approval emits a visible notice instead of pausing silently', async t => {
  const f = await fixture(t), notices = [], recorded = [];
  f.task.status = 'pending';
  f.scheduler.recordEvent = async (task, event) => { recorded.push(event); return null; };
  f.scheduler.notify = event => notices.push(event);
  f.scheduler.execute = async task => {
    const r = f.runtime();
    try {
      return await r.tool(tool, 'wait', { command: 'fixture' }, () => r.host('runCommand', {}, async () => ({ taskDeferred: payload() })));
    } finally { await r.finishSlice(); }
  };
  await f.scheduler.runDue();
  assert.equal(f.task.status, 'waiting_approval');
  assert.equal(f.task.result, 'fixture · 等待授权');
  assert.equal(f.scheduler.events.length, 1);
  assert.equal(f.scheduler.events[0].completed, false);
  assert.equal(f.scheduler.events[0].text, 'fixture · 等待授权');
  assert.equal(notices.length, 1); assert.equal(recorded.length, 1);
});

test('an unverified tool failure keeps the real error and emits a visible notice', async t => {
  const f = await fixture(t), notices = [], recorded = [];
  f.task.status = 'pending';
  f.task.title = '给 ChatGPT 发送继续';
  const detail = 'run_steps: step 1 of 1 failed; 0 step(s) ran before it\nhotkey ERROR (action): hotkey: the requested element did not take focus, so its menu command was not run.';
  f.scheduler.recordEvent = async (task, event) => { recorded.push(event); return null; };
  f.scheduler.notify = event => notices.push(event);
  f.scheduler.execute = async task => {
    const r = f.runtime();
    try {
      return await r.tool({ name: 'desktop_call' }, 'desktop-failure', { name: 'run_steps' }, async () => ({
        isError: true, content: [{ type: 'text', text: detail }],
      }));
    } finally { await r.finishSlice(); }
  };
  await f.scheduler.runDue();
  assert.equal(f.task.status, 'needs_verification');
  assert.match(f.task.result, /给 ChatGPT 发送继续/);
  assert.match(f.task.result, /requested element did not take focus/);
  assert.equal(f.scheduler.events.length, 1);
  assert.match(f.scheduler.events[0].text, /requested element did not take focus/);
  assert.equal(notices.length, 1); assert.equal(recorded.length, 1);
  assert.deepEqual(f.task.execution.lastFailure, { tool: 'desktop_call', message: detail });
});

test('scheduled prompt warns against using hotkey to focus or clear web inputs', async t => {
  const f = await fixture(t);
  const prompt = f.runtime().prompt();
  assert.match(prompt, /hotkey/);
  assert.match(prompt, /desktop_begin_control/);
});
