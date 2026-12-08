import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FullComputerUse } from '../computer/computer-full.mjs';
function fixture(t,{deny=false,hang=false}={}) {
 let effects=0;
 const a=new FullComputerUse('/unused-fixture',async n=>n==='desktopConfirmTool'?{approved:!deny,targets:[]}:true,()=>({start:async()=>{},close:async()=>{},call:async(n,args,signal)=>{
  effects++;if(hang)return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('fixture connection closed')),{once:true}));return{content:[{type:'text',text:'fixture'}]};
 }}));a.audit=async()=>{};t.after(()=>a.closeControl());return{a,call:a.tools().find(t=>t.name==='desktop_call'),count:()=>effects};
}
const input={name:'list_apps',arguments:{},goal:'fixture'};
test('idle and absolute lease expiry are typed and renewable, preserving all prior call IDs',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const f=fixture(t);
 await f.call.execute('once',input);t.mock.timers.tick(120001);assert.equal(f.a.state().reason,'idle_expired');assert.equal(f.a.state().canRenew,true);assert.equal(f.a.catalogRevoked,false);
 await f.a.renewLease();await f.call.execute('once',input);assert.equal(f.count(),1);
 for(let i=0;i<9;i++){await f.call.execute('r'+i,input);t.mock.timers.tick(60000)}
 await f.call.execute('last',input);t.mock.timers.tick(60001);assert.equal(f.a.state().reason,'lease_expired');assert.equal(f.a.state().canRenew,true);
});
test('operation limit has a distinct reason and renew cannot erase action history',async t=>{
 const f=fixture(t);for(let i=0;i<60;i++)await f.call.execute('r'+i,input);
 await assert.rejects(f.call.execute('limit',input),e=>e.desktop.reason==='operation_limit');
 await f.a.renewLease();await f.call.execute('r0',input);assert.equal(f.count(),60);
});
test('user refusal is sticky across all channels and cannot renew',async t=>{
 const f=fixture(t,{deny:true});await assert.rejects(f.call.execute('deny',input),e=>e.desktop.reason==='user_denied'&&!e.desktop.canRenew);
 await assert.rejects(f.a.renewLease());await assert.rejects(f.a.tools().find(t=>t.name==='desktop_begin_control').execute('alternate',{bundleId:'test.fixture',goal:'alternate'}));assert.equal(f.count(),0);
});
test('deadline during dispatched action reports uncertainty, never a renewable timeout',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const f=fixture(t,{hang:true});
 const pending=f.call.execute('one',input);for(let i=0;i<12;i++)await Promise.resolve();assert.equal(f.count(),1);
 const rejected=assert.rejects(pending,e=>e.desktop.reason==='result_unknown'&&e.desktop.result==='unknown'&&!e.desktop.canRenew);
 t.mock.timers.tick(600001);await rejected;await assert.rejects(f.a.renewLease());assert.equal(f.count(),1);
});
test('driver disconnection has a distinct stop reason and never grants an automatic renewal',async t=>{
 const f=fixture(t);f.a.catalogFactory=()=>({start:async()=>{},close:async()=>{},call:async()=>{throw Object.assign(Error('closed'),{code:'ECONNRESET'})}});
 await assert.rejects(f.call.execute('disconnect',input),e=>e.desktop.reason==='driver_disconnected'&&e.desktop.result==='unknown'&&!e.desktop.canRenew);
});
test('scheduled catalog refuses transient snapshot mutation before requesting approval',async t=>{
 const {scheduledContext}=await import('../scheduler/scheduled-execution.mjs');const f=fixture(t);let prompts=0;f.a.host=async()=>{prompts++;return{approved:true}};
 const result=await scheduledContext.run({},()=>f.a.catalogExecute({name:'click',arguments:{pid:42,window_id:7,element_token:'s00000001:1'},goal:'fixture'},{imagesSupported:false}));
 assert.match(JSON.stringify(result),/stable_target_required/);assert.equal(prompts,0);assert.equal(f.count(),0);
});
