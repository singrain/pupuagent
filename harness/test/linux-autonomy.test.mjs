import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Scheduler} from '../scheduler/scheduler.mjs';

async function fixture(t, overrides={}) {
  const root = await mkdtemp(join(tmpdir(),'pupu-autonomy-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let clock = Date.parse('2026-11-01T01:00:00Z');
  const options = {headless:true,now:()=>clock,execute:async ()=>'OK',...overrides};
  const start = async () => { const s = new Scheduler(root,options); await s.init(); return s; };
  const s = await start();
  const create = (fields={},context={}) => s.create({kind:'action',title:'Board',text:'News',dueAt:new Date(clock).toISOString(),...fields},context);
  return {s,start,create,advance:ms=>{clock+=ms;}};
}

const chat = {channel:{channelId:'weixin',chatKey:'single:owner'}};
test('offline results survive restart and retry delivery without a second model call',async t=>{
  let calls=0, sends=0;
  const {s,start,create,advance}=await fixture(t,{execute:async()=>{calls++;return 'fixture';},
    sendToChat:async payload=>{
      assert.equal(payload.chatKey,chat.channel.chatKey);
      assert.match(payload.content,/fixture/);
      return ++sends === 1 ? {ok:false,reason:'CHANNEL_OFFLINE'} : {ok:true};
    }});
  const task=await create({},chat);
  await s.runDue();
  assert.equal(task.deliveryStatus,'queued');
  assert.equal(s.canTrigger(task),false);
  await assert.rejects(s.setChannel(task.id,'local'),/TASK_CHANGED/);
  const restarted=await start();
  await restarted.runDue();
  assert.equal(sends,1);
  advance(30000);
  await restarted.runDue();
  assert.equal(calls,1);
  assert.equal(sends,2);
  assert.equal(restarted.tasks[0].runs,1);
  assert.equal(restarted.tasks[0].history[0].delivery,'received');
  assert.equal(restarted.events.length,1);
});

test('a lost acknowledgement cannot repeat a channel send or action after restart',async t=>{
  let sends=0;
  const {s,create,start}=await fixture(t,{sendToChat:async()=>{sends++;return {ok:false,reason:'SEND_FAILED'};}});
  const task=await create({kind:'reminder'},chat);
  await s.runDue();
  assert.equal(task.deliveryStatus,'failed');
  const interrupted=await create({},chat);
  interrupted.status='running';
  interrupted.outbound={status:'completed',sending:true,target:chat.channel,text:'already sent',retries:0};
  await s.save();
  const restarted=await start();
  await restarted.runDue();
  assert.equal(sends,1);
  assert.equal(restarted.tasks[1].deliveryStatus,'failed');
  assert.match(restarted.tasks[1].result,/already sent/);
});

test('catch up once, keep the original interval and isolate completed journals',async t=>{
  const {s,create,advance,start}=await fixture(t,{execute:async task=>{
    assert.equal(task.execution,undefined);
    task.execution={records:{call:{state:'returned'}}};
    return 'ok';
  }});
  const task=await create({repeatMinutes:60});
  advance(3.5*3600000);
  const restarted=await start();
  await restarted.runDue();
  await restarted.runDue();
  const active=restarted.tasks[0];
  assert.equal(active.runs,1);
  assert.equal(Date.parse(active.dueAt),Date.parse(task.dueAt)+4*3600000);
  const due=active.dueAt;
  assert.ok((await restarted.manualRun(active.id,1,due)).ok);
  assert.equal((await restarted.manualRun(active.id,1,due)).ok,false);
  await restarted.runDue();
  assert.equal(active.dueAt,due);
  assert.equal(active.runs,2);
  for(let n=0;n<14;n++){advance(3600000);await restarted.runDue();}
  assert.equal(active.history.length,12);
  assert.equal(active.history[0].status,'completed');
  assert.equal(active.history[0].run,16);
});

test('query failures retry with bounded delays and only safe failures permit manual recovery',async t=>{
  let calls=0;
  const {s,create,advance}=await fixture(t,{execute:async()=>{
    if (++calls<=4) throw Object.assign(Error('TASK_QUERY_FAILED'),{retrySafe:true});
    return 'recovered';
  }});
  const task=await create();
  for(const delay of [30000,120000,600000]){
    await s.runDue();
    assert.equal(Date.parse(task.nextAttemptAt),s.now()+delay);
    assert.equal(s.events.length,0);
    advance(delay);
  }
  await s.runDue();
  assert.equal(task.status,'failed');
  assert.equal(task.history[0].error,'QUERY');
  assert.equal((await s.manualRun(task.id,3,task.dueAt)).ok,false);
  task.execution={requests:100, records:{}, actionScopes:{}};
  assert.ok((await s.manualRun(task.id,4,task.dueAt)).ok);
  assert.equal(task.execution.requests,100);
  assert.equal(task.attempts,4);
  await s.runDue();
  assert.equal(task.status,'completed');
  const other=await create();
  s.execute=async task=>{
    task.checkpoint.sideEffectStarted=true;
    throw Object.assign(Error('ECONNRESET'),{retrySafe:true});
  };
  await s.runDue();
  assert.equal(other.status,'failed');
  assert.equal(s.canTrigger(other),false);
});

test('compact remote receipts preserve deduplication after 500 turns and restart',async t=>{
  const {LinuxReceipts}=await import('../store/linux-receipts.mjs');
  const {s}=await fixture(t);
  const store=new LinuxReceipts(s.root);
  const bridge={operations:new Map(),admissions:new Map(),deviceById:()=>true};
  for(let i=0;i<520;i++) bridge.operations.set('phone:'+i,{deviceId:'phone',runId:'run'+i,fingerprint:'hash'+i,ended:i!==2});
  store.compact(bridge);
  assert.equal(bridge.operations.size,128);
  assert.ok(bridge.operations.has('phone:2'));
  store.close();
  const restored=new LinuxReceipts(s.root);
  assert.equal(restored.get('phone:1').runId,'run1');
  assert.equal(restored.get('phone:1').fingerprint,'hash1');
  bridge.deviceById=()=>false;
  restored.compact(bridge);
  assert.equal(restored.get('phone:1'),undefined);
  restored.close();
});

test('downtime does not exhaust a recoverable task and ambiguous repeats require review',async t=>{
  const {s,create,start,advance}=await fixture(t);
  const task=await create();
  task.status='running';
  task.execution={spentMs:100,activeSince:s.now(),records:{}};
  task.checkpoint={sideEffectStarted:false};
  advance(2000);
  await s.save();
  advance(12*3600000);
  const restored=await start();
  assert.equal(restored.tasks[0].execution.spentMs,2100);
  assert.equal(restored.tasks[0].status,'pending');
  const repeated=await create({repeatMinutes:10});
  s.execute=async task=>{task.checkpoint.sideEffectStarted=true;throw Error('ECONNRESET');};
  await s.runDue();
  assert.equal(repeated.status,'needs_verification');
  assert.equal(s.canTrigger(repeated),false);
});

test('two failed occurrences stay silent across restart and a recovered result is sent once', async t=>{
  const sent=[];
  let calls=0;
  const {s,start,create,advance}=await fixture(t,{
    execute:async task=>{
      task.toolErrors=[{tool:'web_search',message:'SEARCH_TRANSIENT Exa=HTTP_429 private-query'}];
      if (++calls<3) throw Error('TASK_QUERY_FAILED');
      return 'Verified items only';
    },
    sendToChat:async mail=>{sent.push(mail.content);return {ok:true};},
  });
  await create({repeatMinutes:1440},chat);
  await s.runDue();
  advance(86400000);
  const again=await start();
  await again.runDue();
  assert.deepEqual(sent,[]);
  assert.equal(again.events.length,0);
  const history=again.listTasks().tasks[0].history;
  assert.deepEqual(history.map(r=>r.status),['failed','failed']);
  assert.deepEqual(history[0].issues,['web_search Exa=HTTP_429']);
  advance(86400000);
  await again.runDue();
  assert.equal(sent.length,1);
  assert.match(sent[0],/Verified/);
  assert.doesNotMatch(sent[0],/web_search|private-query/);
});

for (const headless of [true,false]) test('manual resend is scoped to the latest undelivered occurrence '+headless,async t=>{
  let calls=0,online=false,sends=0;
  const {s,start,create,advance}=await fixture(t,{headless,execute:async()=>{calls++;return 'fixture';},
    sendToChat:async payload=>{
      assert.equal(payload.chatKey,chat.channel.chatKey);
      assert.match(payload.content,/fixture/);
      sends++;
      return online ? {ok:true} : {ok:false,reason:'CHANNEL_OFFLINE'};
    }});
  const task=await create({},chat);
  await s.runDue();
  for (const delay of [30000,120000,600000]) { advance(delay);await s.runDue(); }
  const restarted=await start();
  const before=sends;
  const row=restarted.listTasks().tasks[0];
  assert.equal(row.canResend,true);
  online=true;
  assert.equal((await restarted.resend(task.id,task.runs+1,task.dueAt)).ok,false);
  const retry=()=>restarted.resend(task.id,task.runs,task.dueAt);
  assert.equal((await Promise.all([retry(),retry()])).filter(r=>r.delivered).length,1);
  assert.equal(sends,before+1);
  assert.equal(calls,1);
  assert.equal(restarted.listTasks().tasks[0].deliveryStatus,'received');
});
