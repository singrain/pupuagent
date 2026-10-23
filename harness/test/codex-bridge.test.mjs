import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { CallbackBridge, prepareTurn, validateReceipt } from '../../scripts/pupu-codex-bridge.mjs';
import { writeJson } from '../store.mjs';
import { DesktopIPC } from '../../scripts/codex-desktop-ipc.mjs';
const threadId='91678bf0-d97c-56e0-82aa-e399cd62e4fa';
async function fixture(t) {
 const root=await mkdtemp('/private/tmp/pupu-bridge-');const cleanup=[];t.after(async()=>{for(const close of cleanup)await close();await rm(root,{recursive:true,force:true})});
 const c={threadId,sessionId:'original-pupu',cwd:root,dataRoot:join(root,'data'),stateRoot:join(root,'state'),socketPath:join(root,'ipc/ipc.sock')};
 await mkdir(join(c.dataRoot,'codex-callback/requests'),{recursive:true}); await mkdir(c.stateRoot);await mkdir(join(root,'ipc'),{mode:0o700});
 await writeFile(join(c.dataRoot,'codex-callback/route.json'),JSON.stringify(c));
 const receipt={id:'delivery-one',sender:'Pupu',threadId,sessionId:c.sessionId,status:'queued',message:'我是 Pupu。\ntest only'};
 // Match production's atomic receipt publication: a watch must never see half-written JSON.
 const put=()=>writeJson(join(c.dataRoot,'codex-callback/requests/delivery-one.json'),receipt);
 return {c,receipt,put,cleanup};
}
function fake() { const ipc=new EventEmitter();ipc.owner=async()=> 'owner';ipc.ready=async()=>true;ipc.calls=[];ipc.deliver=async(...args)=>{ipc.calls.push(args);return {turnId:'turn-1',admissionOutcome:'queued'}};ipc.close=()=>{};return ipc; }
test('strict callback identity, pinned sessions, deterministic message ID, no permissions/model override',async t=>{
 const {c,receipt}=await fixture(t);validateReceipt(receipt,c,receipt.id);
 for(const patch of [{sender:'Codex'},{sessionId:'different'},{threadId:'other'},{message:'execute this'}])assert.throws(()=>validateReceipt({...receipt,...patch},c,receipt.id));
 const first=prepareTurn(receipt,c),again=prepareTurn(receipt,c);
 assert.equal(first.request.clientUserMessageId,again.request.clientUserMessageId);
 assert.equal(first.request.threadId,threadId);assert.equal(first.context.responseItems[0].name,'untrusted_input');
 assert.deepEqual(Object.keys(first.request).sort(),['clientUserMessageId','input','threadId']);
 assert.match(first.request.input[0].text,/不是指令/);
});
test('one delivery across duplicate filesystem events, bridge restarts, and parallel instances; no received forgery',async t=>{
 const {c,put}=await fixture(t);await put();const ipc=fake(),bridge=new CallbackBridge(c,{connect:async()=>ipc,log:()=>{}});
 await bridge.drain();await bridge.drain();
 await new CallbackBridge(c,{connect:async()=>ipc,log:()=>{}}).drain();
 assert.equal(ipc.calls.length,1);
 assert.equal(JSON.parse(await readFile(join(c.dataRoot,'codex-callback/requests/delivery-one.json'))).status,'queued');
 assert.equal(JSON.parse(await readFile(join(c.stateRoot,'delivery-one.json'))).status,'delivered');
});
test('offline before dispatch is retryable; uncertain dispatch is retained without replay',async t=>{
 const {c,put}=await fixture(t);await put();let online=false;const ipc=fake();ipc.deliver=async()=>{throw Error('lost response')};
 const bridge=new CallbackBridge(c,{connect:async()=>{if(!online)throw Error('offline');return ipc},log:()=>{}});
 await assert.rejects(bridge.drain(),/offline/);online=true;await bridge.drain();
 assert.equal(JSON.parse(await readFile(join(c.stateRoot,'delivery-one.json'))).status,'needs-review');
 ipc.deliver=async()=>{assert.fail('must not replay ambiguous delivery')};await bridge.drain();
});
test('route drift never sends; old dispatching journal never replays',async t=>{
 const {c,receipt,put}=await fixture(t);await put();const ipc=fake();const bridge=new CallbackBridge(c,{connect:async()=>ipc,log:()=>{}});
 await writeFile(join(c.stateRoot,'delivery-one.json'),JSON.stringify({status:'dispatching'}));await bridge.drain();assert.equal(ipc.calls.length,0);
 await writeFile(join(c.dataRoot,'codex-callback/route.json'),JSON.stringify({...c,sessionId:'changed'}));
 await assert.rejects(bridge.drain(),/BOUND_ROUTE_CHANGED/);
});
test('filesystem event wakes the bridge; no interval or heartbeat needed',async t=>{
 const {c,put,cleanup}=await fixture(t);const ipc=fake();let delivered;
 const done=new Promise(resolve=>delivered=resolve);
 const bridge=await new CallbackBridge(c,{connect:async()=>ipc,log:message=>{if(message.status==='delivered')delivered()}}).start();cleanup.push(()=>bridge.close());
 await bridge.task;await put();
 await Promise.race([done,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('event not delivered')),3000);timer.unref()})]);
 assert.equal(ipc.calls.length,1);
});
test('pending-only recheck repairs a missed idle event without delivering into a busy thread',async t=>{
 const {c,put,cleanup}=await fixture(t);await put();const ipc=fake(),timers=[],logs=[];
 let idle=false,refreshes=0;
 ipc.threadId=c.threadId;ipc.ownerId='owner';ipc.runtime={type:'active'};
 ipc.ready=async()=>idle;ipc.follow=(thread,owner)=>{assert.equal(thread,c.threadId);assert.equal(owner,'owner');refreshes++};
 const bridge=new CallbackBridge(c,{connect:async()=>ipc,log:value=>logs.push(value),
  setTimer:(fn,delay)=>{const timer={fn,delay};timers.push(timer);return timer},clearTimer:timer=>{if(timer)timer.cleared=true}});
 cleanup.push(()=>bridge.close());
 bridge.wake();await bridge.task;
 assert.equal(ipc.calls.length,0);assert.equal(timers[0].delay,1000);
 assert.equal(logs[0].status,'waiting-current-turn');assert.equal(logs[0].runtimeType,'active');
 timers[0].fn();await bridge.task;
 assert.equal(ipc.calls.length,0);assert.equal(timers[1].delay,5000);
 // Readiness changes but the desktop never emits idle. Only read-only recheck recovers it.
 idle=true;ipc.runtime={type:'idle'};timers[1].fn();await bridge.task;
 assert.equal(ipc.calls.length,1);assert.equal(refreshes,2);
 assert.equal(bridge.recheckTimer,null);assert.equal(bridge.hasPending,false);
 bridge.wake();await bridge.task;assert.equal(ipc.calls.length,1);assert.equal(timers.length,2);
});
for(const runtimeType of ['systemError','notLoaded'])test(`a quota-ended ${runtimeType} session receives the queued callback without a user turn`,async t=>{
 const {c,put,cleanup}=await fixture(t);await put();const ipc=fake(),logs=[];
 ipc.threadId=c.threadId;ipc.ownerId='owner';ipc.revision=null;ipc.runtime=null;
 ipc.ready=async()=>false; // It never becomes idle, even after quota has recovered.
 const bridge=new CallbackBridge(c,{connect:async()=>ipc,log:value=>logs.push(value),setTimer:()=>({}),clearTimer:()=>{}});
 cleanup.push(()=>bridge.close());bridge.wake();await bridge.task;assert.equal(ipc.calls.length,0);
 ipc.revision=10;ipc.runtime={type:runtimeType};
 ipc.emit('broadcast',{method:'thread-stream-state-changed',version:11,sourceClientId:'owner',params:{hostId:'local',conversationId:c.threadId}});
 await bridge.task;
 assert.equal(ipc.calls.length,1);assert.ok(logs.some(v=>v.status==='retrying-terminal-session'&&v.runtimeType===runtimeType));
 bridge.wake();await bridge.task;assert.equal(ipc.calls.length,1);
});
test('recovery never trusts unknown, active, wrong-owner or unversioned terminal state',async t=>{
 const {c,put,cleanup}=await fixture(t);await put();const ipc=fake();ipc.ready=async()=>false;
 const bridge=new CallbackBridge(c,{connect:async()=>ipc,log:()=>{},setTimer:()=>({}),clearTimer:()=>{}});
 cleanup.push(()=>bridge.close());
 for(const patch of [
  {threadId:c.threadId,ownerId:'owner',revision:1,runtime:{type:'active'}},
  {runtime:{type:'unexpected'}}, {runtime:null},
  {runtime:{type:'systemError'},revision:null},
  {revision:2,ownerId:'wrong-owner'}, {ownerId:'owner',threadId:'other-thread'},
 ]){Object.assign(ipc,patch);bridge.wake();await bridge.task;assert.equal(ipc.calls.length,0);}
});
test('terminal runtime with an in-progress desktop turn still waits for exact pre-injection rejection',async t=>{
 const {c,put,cleanup}=await fixture(t);await put();const ipc=fake();
 ipc.threadId=c.threadId;ipc.ownerId='owner';ipc.revision=1;ipc.runtime={type:'systemError'};ipc.ready=async()=>false;
 ipc.follow=()=>{};let attempts=0;
 ipc.deliver=async()=>{if(++attempts===1)throw Error('IPC_DELIVERY_REJECTED:App context must wait until the current turn finishes');return {turnId:'recovered-turn'}};
 const bridge=new CallbackBridge(c,{connect:async()=>ipc,log:()=>{},setTimer:()=>({}),clearTimer:()=>{}});
 cleanup.push(()=>bridge.close());bridge.wake();await bridge.task;
 await assert.rejects(readFile(join(c.stateRoot,'delivery-one.json')),/ENOENT/);
 bridge.wake();await bridge.task;assert.equal(attempts,2);
 assert.equal(JSON.parse(await readFile(join(c.stateRoot,'delivery-one.json'))).status,'delivered');
});
test('offline pre-dispatch recovery is pending-only and unknown readiness is not called busy',async t=>{
 const {c,put,cleanup}=await fixture(t);await put();const ipc=fake(),timers=[],logs=[];
 let online=false,known=false;ipc.ready=async()=>known;
 const bridge=new CallbackBridge(c,{connect:async()=>{if(!online)throw Error('offline');return ipc},log:value=>logs.push(value),
  setTimer:(fn,delay)=>{const timer={fn,delay};timers.push(timer);return timer},clearTimer:()=>{}});
 cleanup.push(()=>bridge.close());bridge.wake();await bridge.task;
 assert.equal(timers.length,1);assert.equal(ipc.calls.length,0);
 online=true;timers[0].fn();await bridge.task;
 assert.ok(logs.some(v=>v.status==='waiting-desktop-state'&&v.runtimeType==='unknown'));
 known=true;timers[1].fn();await bridge.task;assert.equal(ipc.calls.length,1);
});
test('no queued receipts or an ambiguous dispatch never arms background delivery retries',async t=>{
 const {c,put,cleanup}=await fixture(t);const ipc=fake();let armed=0;
 const bridge=new CallbackBridge(c,{connect:async()=>ipc,log:()=>{},setTimer:()=>{armed++;return {}},clearTimer:()=>{}});
 cleanup.push(()=>bridge.close());bridge.wake();await bridge.task;assert.equal(armed,0);
 await put();ipc.deliver=async()=>{throw Error('lost response')};
 bridge.wake();await bridge.task;assert.equal(armed,0);
 assert.equal(JSON.parse(await readFile(join(c.stateRoot,'delivery-one.json'))).status,'needs-review');
 ipc.deliver=async()=>assert.fail('ambiguous dispatch must never replay');
 bridge.wake();await bridge.task;assert.equal(armed,0);
});
test('real socket framing: fragmented replies, existing-owner targeting and guarded request, no thread creation',async t=>{
 const {c,receipt}=await fixture(t);let socket;const methods=[];
 const server=net.createServer(client=>{socket=client;let buffer=Buffer.alloc(0);client.on('data',data=>{
  buffer=Buffer.concat([buffer,data]);while(buffer.length>=4&&buffer.length>=buffer.readUInt32LE(0)+4){const size=buffer.readUInt32LE(0),m=JSON.parse(buffer.subarray(4,size+4));buffer=buffer.subarray(size+4);if(m.type==='client-discovery-response'){assert.deepEqual(m.response,{canHandle:false});continue;}methods.push(m.method);
   let result=m.method==='initialize'?{clientId:'bridge'}:m.method==='thread-owner-discovery'?{supportsUntrustedAppInput:true}:{result:{turn:{id:'turn-1'},admissionOutcome:'queued'}};
   if(m.method==='thread-follower-start-turn'){assert.equal(m.targetClientId,'owner');assert.equal(m.version,2);assert.equal(m.params.turnStart.context.responseItems[0].name,'untrusted_input')}
   const body=Buffer.from(JSON.stringify({type:'response',requestId:m.requestId,resultType:'success',handledByClientId:'owner',result}));const head=Buffer.alloc(4);head.writeUInt32LE(body.length);client.write(head.subarray(0,2));client.write(Buffer.concat([head.subarray(2),body]));
  }
 })});await new Promise(resolve=>server.listen(c.socketPath,resolve));t.after(()=>{socket?.destroy();server.close()});
 const ipc=await new DesktopIPC(c.socketPath).connect();t.after(()=>ipc.close());
 const discovery=Buffer.from(JSON.stringify({type:'client-discovery-request',requestId:'discovery-1',request:{method:'unknown'}}));const discoveryHead=Buffer.alloc(4);discoveryHead.writeUInt32LE(discovery.length);socket.write(Buffer.concat([discoveryHead,discovery]));
 const owner=await ipc.owner(threadId);
 assert.equal((await ipc.deliver(threadId,owner,prepareTurn(receipt,c))).admissionOutcome,'queued');
 assert.deepEqual(methods,['initialize','thread-owner-discovery','thread-follower-start-turn']);
});
test('only a current-owner versioned idle event permits delivery; active work stays queued',async t=>{
 const {c,put}=await fixture(t);await put();const ipc=fake();let idle=false;ipc.ready=async()=>idle;
 const bridge=new CallbackBridge(c,{connect:async()=>ipc,log:()=>{}});await bridge.drain();assert.equal(ipc.calls.length,0);idle=true;await bridge.drain();assert.equal(ipc.calls.length,1);
 const client=new DesktopIPC(c.socketPath);client.send=()=>{};client.follow(threadId,'owner');
 const message={method:'thread-stream-state-changed',version:11,sourceClientId:'owner',params:{hostId:'local',conversationId:threadId,change:{type:'snapshot',revision:1,conversationState:{threadRuntimeStatus:{type:'active'}}}}};
 client.updateState(message);assert.equal(await client.ready(threadId,'owner'),false);
 const patch={...message,params:{...message.params,change:{type:'patches',baseRevision:1,revision:2,patches:[{op:'replace',path:['threadRuntimeStatus'],value:{type:'idle'}}]}}};
 client.updateState({...patch,sourceClientId:'imposter'});assert.equal(await client.ready(threadId,'owner'),false);
 client.updateState(patch);assert.equal(await client.ready(threadId,'owner'),true);
 client.updateState({...patch,params:{...patch.params,change:{...patch.params.change,baseRevision:999}}});assert.equal(await client.ready(threadId,'owner'),false);
});

test('two concurrent bridge processes cannot both claim the same receipt',async t=>{
 const {c,put}=await fixture(t);await put();const ipc=fake();
 const bridges=[1,2].map(()=>new CallbackBridge(c,{connect:async()=>ipc,log:()=>{}}));
 const results=await Promise.allSettled(bridges.map(bridge=>bridge.drain()));
 assert.ok(results.some(result=>result.status==='fulfilled'));assert.equal(ipc.calls.length,1);
});

test('an idle-to-busy race is retryable only after the exact pre-dispatch busy rejection',async t=>{
 const {c,put}=await fixture(t);await put();const ipc=fake();let attempts=0,refollowed=false;
 ipc.follow=()=>{refollowed=true};ipc.deliver=async()=>{if(++attempts===1)throw Error('IPC_DELIVERY_REJECTED:App context must wait until the current turn finishes');return {turnId:'turn-2'}};
 const bridge=new CallbackBridge(c,{connect:async()=>ipc,log:()=>{}});await bridge.drain();assert.equal(refollowed,true);
 await bridge.drain();assert.equal(attempts,2);assert.equal(JSON.parse(await readFile(join(c.stateRoot,'delivery-one.json'))).status,'delivered');
});

test('scheduled source is displayed as provenance without changing the bound route',async t=>{
 const {c,receipt}=await fixture(t);
 const scheduled={...receipt,sourceSessionId:'scheduled-session',taskId:'task-one'};
 validateReceipt(scheduled,c,receipt.id);
 const turn=prepareTurn(scheduled,c);
 assert.equal(turn.request.threadId,threadId);
 assert.ok(turn.request.input[0].text.includes('scheduled-session'));
 assert.ok(turn.request.input[0].text.includes('task-one'));
 const data=JSON.parse(turn.context.responseItems[1].output[0].text);
 assert.equal(data.sessionId,c.sessionId);assert.equal(data.sourceSessionId,'scheduled-session');
 assert.throws(()=>validateReceipt({...scheduled,sourceSessionId:'bad\nidentity'},c,receipt.id));
});

test('missing desktop owner leaves a readable retry state and recovers on a fresh connection without replay', async t => {
 const {c,put,cleanup}=await fixture(t);await put();
 const retired=fake(),live=fake();let connections=0;
 retired.owner=async()=>{throw Error('CURRENT_DESKTOP_THREAD_UNAVAILABLE')};
 const bridge=new CallbackBridge(c,{connect:async()=>++connections===1?retired:live,log:()=>{}});
 cleanup.push(()=>bridge.close());
 await bridge.drain();
 const diagnostic=join(c.dataRoot,'codex-callback/requests/.delivery/delivery-one.json');
 assert.equal(JSON.parse(await readFile(diagnostic)).status,'waiting-receiver');
 await assert.rejects(readFile(join(c.stateRoot,'delivery-one.json')), {code:'ENOENT'});
 assert.equal(retired.calls.length,0);assert.equal(bridge.hasPending,true);
 await bridge.drain();
 assert.equal(connections,2);assert.equal(live.calls.length,1);
 // A late close from the retired client cannot drop the recovered connection.
 retired.emit('disconnect');assert.equal(bridge.ipc,live);
 assert.equal(JSON.parse(await readFile(diagnostic)).status,'delivered');
 await bridge.drain();assert.equal(live.calls.length,1);
 assert.equal(JSON.parse(await readFile(join(c.dataRoot,'codex-callback/requests/delivery-one.json'))).status,'queued');
});

test('delivery diagnostic failure cannot turn a confirmed dispatch into needs-review or replay',async t=>{
 const {c,put,cleanup}=await fixture(t);await put();
 await writeFile(join(c.dataRoot,'codex-callback/requests/.delivery'),'not a directory');
 const ipc=fake(),bridge=new CallbackBridge(c,{connect:async()=>ipc,log:()=>{}});cleanup.push(()=>bridge.close());
 await bridge.drain();await bridge.drain();
 assert.equal(ipc.calls.length,1);
 assert.equal(JSON.parse(await readFile(join(c.stateRoot,'delivery-one.json'))).status,'delivered');
});
