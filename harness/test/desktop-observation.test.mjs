import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FullComputerUse} from '../computer/computer-full.mjs';
import {batchFailure} from '../computer/desktop-outcome.mjs';
const target={pid:42,windowId:7,bundleId:'example.fixture',launchDate:1};
const action={click:{pid:42,window_id:7,role:'link',name:'PUBLIC'}};
const batch=(step=action)=>({name:'run_steps',arguments:{steps:[step]},goal:'PUBLIC fixture'});
function failed(phase='find',code='ambiguous',tool='click') {return {isError:true,content:[{type:'text',text:'Untrusted diagnostic prose; never parsed.'}],structuredContent:{ok:false,total:1,executed:1,failed_step:0,steps:[{index:0,tool,ok:false,phase,code,target:{window:{pid:42,window_id:7}}}]}};}
function fixture(t,responses) {
 const events=[];let valid=true,revision='1'.repeat(64),snapshot=1,readFails=false;
 const access=new FullComputerUse('/unused-observation-fixture',async(name,args)=>{
  events.push({host:name,args});
  if(name==='desktopConfirmTool')return{approved:true,targets:[target],authorizationRevision:revision};
  if(name==='desktopValidateTool'&&args._desktopRecovery){if(!valid||args.authorizationRevision!==revision)throw Object.assign(Error('invalid recovery'),{code:'desktop_target'});return{recoveryValid:true};}
  return true;
 },()=>({start:async()=>{},close:async()=>{},call:async(name,args)=>{
  events.push({driver:name,args,signal:access.catalogController?.signal});if(name==='run_steps')return responses.shift();
  if(readFails&&name!=='run_steps')return{isError:true,content:[{type:'text',text:'No content produced (neither AX tree nor screenshot succeeded)'}],structuredContent:{}};
  return{content:[{type:'text',text:'PUBLIC fresh observation'}],structuredContent:{snapshot_id:'s'+(++snapshot).toString(16).padStart(8,'0')}};
 }}));access.audit=async()=>{};t.after(()=>access.closeControl());
 const call=access.tools().find(t=>t.name==='desktop_call');
 return{access,events,call,breakReads:()=>{readFails=true;},read:()=>call.execute('read-'+snapshot,{name:'get_window_state',arguments:{pid:42,window_id:7},goal:'PUBLIC read'}),invalidate:()=>valid=false,revoke:()=>revision='2'.repeat(64)};
}
test('first find ambiguity is proven not_dispatched; fresh authorized read allows corrected step without killing the run',async t=>{
 const f=fixture(t,[failed(),{content:[]}]);const result=await f.call.execute('find',batch());
 assert.equal(result.details.steps[0].desktopOutcome.action,'not_dispatched');assert.equal(result.details.steps[0].desktopOutcome.phase,'find');assert.equal(f.access.state().phase,'recovering');
 await assert.rejects(f.call.execute('too-early',batch({click:{...action.click,nth:1}})),/重新观察/);
 await assert.rejects(f.call.execute('foreign',{name:'get_window_state',arguments:{pid:42,window_id:8},goal:'fixture'}));
 assert.equal(f.events.filter(e=>e.driver).length,1);await f.read();assert.equal(f.access.state().phase,'ready');assert.doesNotThrow(()=>f.access.assertAlternativeAllowed('run_command'));
 await f.call.execute('corrected',batch({click:{...action.click,nth:1}}));assert.equal(f.events.filter(e=>e.driver==='run_steps').length,2);
});
test('expect mismatch preserves returned action, stops remaining batch and does not replay it after read or a new call ID',async t=>{
 const f=fixture(t,[failed('expect','unexpected_state')]);
 const input={...batch({...action,expect:[{name:'PUBLIC result'}]}),arguments:{steps:[{...action,expect:[{name:'PUBLIC result'}]},{click:{pid:42,window_id:7,name:'MUST NOT RUN'}}]}};
 const result=await f.call.execute('expect',input);assert.equal(result.details.batch.completedSteps,0);assert.equal(result.details.batch.unattemptedSteps,1);
 assert.equal(result.details.steps[0].desktopOutcome.action,'returned');assert.equal(result.details.steps[0].desktopOutcome.verification,'mismatch');
 await f.read();const retry=await f.call.execute('new-id',batch({...action,expect:[{name:'DIFFERENT ASSERTION'}]}));assert.equal(retry.isError,true);assert.match(JSON.stringify(retry),/not_replayed/);
 await f.call.execute('expect',input);assert.equal(f.events.filter(e=>e.driver==='run_steps').length,1);
});
test('named app aliases cannot bypass returned-action protection',async t=>{
 const f=fixture(t,[failed('expect','not_found')]);
 f.access.host=async(name,args)=>{if(name==='desktopConfirmTool')return{approved:true,targets:[{...target,appSelectors:['PUBLIC_APP']}],authorizationRevision:'1'.repeat(64)};if(args._desktopRecovery)return{recoveryValid:true};return true;};
 await f.call.execute('named',batch({click:{app:'PUBLIC_APP',window_id:7,role:'link',name:'PUBLIC'},expect:[{name:'PUBLIC'}]}));await f.read();
 const retry=await f.call.execute('alias',batch({tool:'click',args:{app:'PUBLIC_APP',window_id:7,role:'link',name:'PUBLIC'}}));assert.equal(retry.isError,true);assert.equal(f.events.filter(e=>e.driver==='run_steps').length,1);
});
test('wait_for requires structural phase evidence, while error text and contradictory envelopes remain unknown',()=>{
 const args=batch({...action,wait_for:{name:'PUBLIC'}}).arguments;
 assert.equal(batchFailure('run_steps',args,failed('wait_for','not_found')).action,'not_dispatched');
 for(const raw of [{isError:true,content:[{type:'text',text:'0 step(s) ran; ERROR (find)'}]}, {...failed(),structuredContent:{...failed().structuredContent,executed:0}}, {...failed(),structuredContent:{...failed().structuredContent,failed_step:1}}, {...failed(),structuredContent:{...failed().structuredContent,refusal:{code:'denied'}}}]){
  const outcome=batchFailure('run_steps',args,raw);assert.equal(outcome.action,'unknown');assert.equal(outcome.recoverable,false);
 }
 assert.equal(batchFailure('run_steps',batch().arguments,failed('expect','not_found')).action,'unknown','input has no expect');
});
test('action error is not a precondition error; uncertain effects block command and Codex alternatives',async t=>{
 const f=fixture(t,[failed('action','unknown_driver_error')]);const result=await f.call.execute('action-error',batch());
 assert.equal(result.details.steps[0].desktopOutcome.reason,'action_failed');assert.equal(result.details.steps[0].desktopOutcome.action,'unknown');
 for(const name of ['run_command','codex_task'])assert.throws(()=>f.access.assertAlternativeAllowed(name));
 await assert.rejects(f.read());assert.equal(f.events.filter(e=>e.driver).length,1);
});
test('earlier successful batch steps remain recorded when a later find fails',async t=>{
 const f=fixture(t,[{content:[{type:'text',text:'PUBLIC first returned'}]},failed()]);
 const result=await f.call.execute('partial',{...batch(),arguments:{steps:[{click:{...action.click,name:'FIRST'}},action,{click:{...action.click,name:'THIRD'}}]}});
 assert.equal(result.details.batch.completedSteps,1);assert.equal(result.details.batch.failedStep,1);assert.equal(result.details.batch.unattemptedSteps,1);assert.match(result.content[0].text,/first returned/);await f.read();
 const replay=await f.call.execute('partial-new-id',batch({click:{...action.click,name:'FIRST'}}));assert.equal(replay.isError,true);assert.equal(f.events.filter(e=>e.driver==='run_steps').length,2);
});
for(const reason of ['revoked','locked-or-closed'])test(`recovery refuses ${reason} target before any read`,async t=>{
 const f=fixture(t,[failed()]);await f.call.execute('failure',batch());if(reason==='revoked')f.revoke();else f.invalidate();
 await assert.rejects(f.read());assert.equal(f.events.filter(e=>e.driver).length,1);assert.equal(f.access.state().phase,'stopped');assert.throws(()=>f.access.assertAlternativeAllowed('run_command'));
});
test('recovery read does not reset absolute lease, operation counters, or duplicate call journal',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const f=fixture(t,[failed()]);await f.call.execute('failure',batch());
 const journal=f.access.catalogCalls;const started=f.access.catalogStarted;t.mock.timers.tick(100000);await f.read();
 assert.equal(f.access.catalogStarted,started);assert.equal(f.access.catalogOperations,2);assert.equal(f.access.catalogCalls,journal);
 for(let i=0;i<4;i++){t.mock.timers.tick(100000);await f.call.execute('keep-'+i,{name:'get_window_state',arguments:{pid:42,window_id:7},goal:'PUBLIC read'});}
 t.mock.timers.tick(100001);assert.equal(f.access.state().reason,'lease_expired');assert.equal(f.access.catalogCalls,journal);
});
test('missing native scope identity or unknown envelope fails closed; no success fallback text leaks',async t=>{
 const f=fixture(t,[{isError:true,content:[]}]);const result=await f.call.execute('bare',batch());assert.equal(f.access.state().reason,'result_unknown');assert.doesNotMatch(JSON.stringify(result),/Action executed\./);await assert.rejects(f.read());
 const g=fixture(t,[failed()]);g.access.host=async n=>n==='desktopConfirmTool'?{approved:true,targets:[{pid:42}],authorizationRevision:'1'.repeat(64)}:true;
 await g.call.execute('missing-identity',batch());assert.equal(g.access.state().phase,'stopped');
});
test('driver disconnect and cancelled permission never become observation recovery',async t=>{
 const f=fixture(t,[]);f.access.catalogFactory=()=>({start:async()=>{},close:async()=>{},call:async()=>{throw Object.assign(Error('closed'),{code:'EPIPE'})}});
 assert.equal((await f.call.execute('disconnect',batch())).isError,true);assert.equal(f.access.state().reason,'driver_disconnected');assert.equal(f.access.state().outcome.action,'unknown');
 const g=fixture(t,[]);g.access.host=async()=>{throw Object.assign(Error('denied'),{code:'desktop_denied'})};assert.equal((await g.call.execute('cancel',batch())).isError,true);assert.equal(g.access.state().reason,'user_denied');await assert.rejects(g.read());
});
test('a previously returned opaque-token action cannot be replayed after a later precondition failure',async t=>{
 const f=fixture(t,[{content:[]},failed()]);
 const result=await f.call.execute('opaque-partial',{...batch(),arguments:{steps:[{click:{pid:42,window_id:7,element_token:'s00000001:1'}},action]}});
 assert.match(JSON.stringify(result),/earlier_returned_action_identity_unavailable/);await assert.rejects(f.read());assert.equal(f.access.state().phase,'needs_user_review');assert.doesNotMatch(JSON.stringify(result),/observe_original_target/);
 await assert.rejects(f.call.execute('replay',batch()));assert.equal(f.events.filter(e=>e.driver==='run_steps').length,2);
});
test('declining a recovery read prevents dispatch and stops all alternative write routes',async t=>{
 const f=fixture(t,[failed()]);await f.call.execute('failure',batch());const host=f.access.host;
 f.access.host=async(name,args)=>name==='desktopConfirmTool'?{approved:false}:host(name,args);
 await assert.rejects(f.read());assert.equal(f.events.filter(e=>e.driver).length,1);assert.equal(f.access.state().reason,'user_denied');
 assert.throws(()=>f.access.assertAlternativeAllowed('codex_task'));
});

test('opaque returned action is terminal needs_user_review, not an infinite observation loop',async t=>{
 const f=fixture(t,[failed('expect','unexpected_state')]);
 const result=await f.call.execute('opaque-expect',batch({click:{pid:42,window_id:7,element_token:'s00000001:1'},expect:[{name:'PUBLIC'}]}));
 assert.equal(f.access.state().phase,'needs_user_review');assert.equal(f.access.state().canRenew,false);assert.equal(f.access.catalogDrivers.size,0);assert.equal(f.events.find(e=>e.driver).signal.aborted,true);assert.equal(f.access.catalogController,null);
 assert.equal(f.access.state().outcome.action,'returned');assert.equal(f.access.state().outcome.nextStep,'request_user_review');
 assert.doesNotMatch(JSON.stringify(result),/observe_original_target/);
 for(let i=0;i<3;i++)await assert.rejects(f.call.execute('read-'+i,{name:'get_window_state',arguments:{pid:42,window_id:7},goal:'PUBLIC'}),e=>e.desktop.phase==='needs_user_review');
 await assert.rejects(f.access.renewLease());assert.equal(f.events.filter(e=>e.driver).length,1);
 for(const name of ['run_command','codex_task'])assert.throws(()=>f.access.assertAlternativeAllowed(name));
});
test('a failed screenshot read reports itself and leaves the session usable',async t=>{
 const f=fixture(t,[]);f.breakReads();
 const result=await f.read();assert.equal(result.isError,true);
 const outcome=result.details.desktopOutcome;
 assert.equal(outcome.reason,'read_unavailable');
 assert.equal(outcome.action,'not_dispatched');
 assert.equal(outcome.nextStep,'continue');
 // The point of the fix: the failing read must not strand every other route in the turn.
 assert.equal(f.access.state().phase,'ready');
 assert.doesNotThrow(()=>f.access.assertAlternativeAllowed('run_command'));
 await assert.doesNotReject(f.read());
});
test('a failed screenshot read is not an observation mismatch and grants no recovery',()=>{
 for(const name of ['get_window_state','list_windows','check_permissions','zoom','move_cursor','get_screen_size']){
  const outcome=batchFailure(name,{pid:42,window_id:7},{isError:true,structuredContent:{}});
  assert.equal(outcome.reason,'read_unavailable',name);assert.equal(outcome.recoverable,true,name);
  assert.equal(outcome.nextStep,'continue',name);assert.equal(outcome.action,'not_dispatched',name);
 }
});
test('stale_element_token enters recovering on the original target instead of killing the turn',async t=>{
 const f=fixture(t,[failed('find','stale_element_token'),{content:[]}]);
 const result=await f.call.execute('stale',batch());
 assert.equal(result.details.steps[0].desktopOutcome.action,'not_dispatched');
 assert.equal(result.details.steps[0].desktopOutcome.code,'stale_element_token');
 assert.equal(result.details.steps[0].desktopOutcome.recoverable,true);
 assert.equal(f.access.state().phase,'recovering');
 await f.read();
 assert.equal(f.access.state().phase,'ready');
 await f.call.execute('fresh-click',batch());
 assert.equal(f.events.filter(e=>e.driver==='run_steps').length,2);
 // Direct single-action stale token (both structured code and plain CuaDriver diagnostic text)
 const directCode=batchFailure('click',{pid:42,window_id:7,element_token:'s00000001:3'},{isError:true,structuredContent:{code:'stale_element_token'}});
 assert.equal(directCode.recoverable,true);assert.equal(directCode.nextStep,'observe_original_target');assert.equal(directCode.action,'not_dispatched');
 const directText=batchFailure('click',{pid:42,window_id:7,element_token:'s00000001:3'},{isError:true,content:[{type:'text',text:'element_token is stale; call get_window_state again'}],structuredContent:{}});
 assert.equal(directText.recoverable,true);assert.equal(directText.code,'stale_element_token');assert.equal(directText.nextStep,'observe_original_target');
});

