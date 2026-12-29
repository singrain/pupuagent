import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catalog, catalogArguments, discover, SanitizingJsonSchemaValidator } from '../computer/computer-catalog.mjs';
import { CatalogDriver, FullComputerUse, guardComputerPaths, bindApprovedApps, desktopPermissionStopped } from '../computer/computer-full.mjs';
import { scheduledContext } from '../scheduler/scheduled-execution.mjs';
function sample(s) {
  if(s.enum)return s.enum[0];if(s.const!==undefined)return s.const;
  if(s.anyOf||s.oneOf)return sample((s.anyOf||s.oneOf)[0]);
  const type=Array.isArray(s.type)?s.type.find(t=>t!=='null'):s.type;
  if(type==='object')return Object.fromEntries((s.required||[]).map(k=>[k,sample(s.properties[k])]));
  if(type==='array')return Array.from({length:s.minItems||0},()=>sample(s.items));
  if(type==='integer'||type==='number')return s.minimum||1;
  if(type==='boolean')return false;
  return 'PUBLIC';
}
test('full catalog discovery preserves the caller visibility choice through dispatch', async t => {
  const f = await fixture(t);
  for (const on_screen_only of [false, true]) {
    const args = { pid: 42, on_screen_only };
    await f.call.execute(`visibility-${on_screen_only}`, { name: 'list_windows', arguments: args, goal: 'PUBLIC_FIXTURE' });
    const dispatched = f.events.filter(event => event.name === 'dispatch').at(-1);
    assert.equal(dispatched.args.on_screen_only, on_screen_only);
    let request;
    await CatalogDriver.prototype.call.call({ client: { callTool: async value => { request = value; return { content: [] }; } } }, 'list_windows', dispatched.args);
    assert.deepEqual(request, { name: 'list_windows', arguments: args });
  }
});
async function fixture(t, { approve=true, failure=false, images=false }={}) {
  const root=await mkdtemp(join(tmpdir(),'pupu-full-cua-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const events=[];
  const access=new FullComputerUse(root,async(name,args)=>{
    events.push({name,args});
    if(name==='desktopConfirmTool')return {approved:approve,targets:[{pid:42,appSelectors:['PUBLIC_APP']},{pid:43,appSelectors:['OTHER_PUBLIC_APP']}]};
    return true;
  },options=>({start:async()=>events.push({name:'start',options}),close:async()=>events.push({name:'close'}),call:async(name,args)=>{
    events.push({name:'dispatch',tool:name,args});if(failure)throw Error('fixture dropped reply');
    return {content:[{type:'text',text:'PUBLIC_RESULT'},...(images?[{type:'image',data:'PUBLIC_IMAGE_FIXTURE',mimeType:'image/png'}]:[])],structuredContent:{effect:'unverifiable'}};
  }}));
  t.after(()=>access.closeControl());
  const call=access.tools('fixture-provider',{files:{guard:async p=>'/AUTHORIZED/'+p.replace(/^\//,'')},imagesSupported:false}).find(t=>t.name==='desktop_call');
  return {access,events,call};
}
test('all 60 pinned component tools have schemas, are discoverable and traverse the same confirmation path',async t=>{
  assert.equal(catalog.tools.length,60);assert.equal(discover().tools.length,60);
  const f=await fixture(t);
  for(const tool of catalog.tools){
    assert.deepEqual(discover({name:tool.name}).parameters,tool.inputSchema);
    const args=sample(tool.inputSchema);if(tool.name==='run_steps')args.steps=[{click:{pid:42,window_id:7,element_token:'s00000001:1'}}];
    await f.call.execute(tool.name,{name:tool.name,arguments:args,goal:'public fixture only'});
  }
  assert.equal(f.events.filter(e=>e.name==='desktopConfirmTool').length,60);
  assert.equal(new Set(f.events.filter(e=>e.name==='dispatch').map(e=>e.tool)).size,60);
  assert.equal(f.events[0].name,'desktopConfirmTool','no helper launch before the user approves');
});
test('unknown tools, schema mismatch and local path denials never request approval or dispatch',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.call.execute('unknown',{name:'shell_escape',arguments:{},goal:'PUBLIC'}));
  await assert.rejects(f.call.execute('wrong',{name:'hotkey',arguments:{keys:'cmd+a'},goal:'PUBLIC'}));
  assert.equal(f.events.length,0);
  await assert.rejects(guardComputerPaths({output_dir:'/PRIVATE'}, {guard:async()=>{throw Error('denied');}}));
  assert.equal(catalogArguments('click',{pid:42,window_id:7,delivery_mode:'foreground'}).delivery_mode,'foreground');
});
test('user rejection revokes further calls in that run; a new run resets independently',async t=>{
  const f=await fixture(t,{approve:false});
  await assert.rejects(f.call.execute('deny',{name:'clipboard_read',arguments:{},goal:'PUBLIC'}));
  await assert.rejects(f.call.execute('retry',{name:'list_apps',arguments:{},goal:'PUBLIC'}));
  assert.equal(f.events.filter(e=>e.name==='desktopConfirmTool').length,1);assert.equal(f.events.filter(e=>e.name==='dispatch').length,0);
  f.access.beginRun();await assert.rejects(f.call.execute('new-run',{name:'list_apps',arguments:{},goal:'PUBLIC'}));
  assert.equal(f.events.filter(e=>e.name==='desktopConfirmTool').length,2);
});
test('same call ID is idempotent, mismatched reuse refuses and uncertain result is never replayed',async t=>{
  const f=await fixture(t);const input={name:'hotkey',arguments:{keys:['cmd','a'],pid:42,window_id:7},goal:'PUBLIC'};
  await f.call.execute('once',input);await f.call.execute('once',input);
  assert.equal(f.events.filter(e=>e.name==='dispatch').length,1);
  await assert.rejects(f.call.execute('once',{...input,goal:'changed'}));
  const u=await fixture(t,{failure:true});await assert.rejects(u.call.execute('uncertain',input),/结果未确认/);
  await assert.rejects(u.call.execute('another',input));assert.equal(u.events.filter(e=>e.name==='dispatch').length,1);
});
test('images are never falsely supplied to a text-only model and every batch step needs approval',async t=>{
  const f=await fixture(t,{images:true});
  const result=await f.call.execute('capture',{name:'get_desktop_state',arguments:{},goal:'PUBLIC screenshot'});
  assert.ok(result.content.every(c=>c.type!=='image'));assert.ok(result.content.some(c=>/不支持图像/.test(c.text||'')));
  const before=f.events.filter(e=>e.name==='desktopConfirmTool').length;
  await f.call.execute('steps',{name:'run_steps',arguments:{steps:[{click:{pid:42}},{hotkey:{keys:['tab'],pid:42}}]},goal:'PUBLIC batch'});
  assert.equal(f.events.filter(e=>e.name==='desktopConfirmTool').length-before,2);
});
test('stop during native approval prevents late acceptance from dispatching',async t=>{
  const root=await mkdtemp(join(tmpdir(),'pupu-full-stop-'));t.after(()=>rm(root,{recursive:true,force:true}));
  let approve,entered;const ready=new Promise(r=>entered=r);let dispatched=0;
  const access=new FullComputerUse(root,async name=>name==='desktopConfirmTool'?new Promise(r=>{approve=r;entered();}):true,()=>({start:async()=>{},close:async()=>{},call:async()=>{dispatched++;return {content:[]};}}));
  const tool=access.tools().find(t=>t.name==='desktop_call');const signal=new AbortController();
  const pending=tool.execute('stop',{name:'list_apps',arguments:{},goal:'PUBLIC'},signal.signal);const rejection=assert.rejects(pending);
  await ready;signal.abort();await access.closeControl();approve({approved:true,targets:[]});await rejection;assert.equal(dispatched,0);
});
test('separate batch approvals retain the named target and clear stale windows when changing apps',async t=>{
  const f=await fixture(t);
  await f.call.execute('inherited',{name:'run_steps',arguments:{steps:[
    {click:{app:'PUBLIC_APP',window:'PUBLIC_WINDOW',role:'button',name:'Next'}},
    {tool:'hotkey',args:{keys:['tab']}},
    {click:{app:'OTHER_PUBLIC_APP',role:'button',name:'Next'}},
    {hotkey:{keys:['tab']}}
  ]},goal:'PUBLIC target inheritance'});
  const dispatched=f.events.filter(e=>e.name==='dispatch').map(e=>e.args);
  assert.equal(dispatched.length,4);
  assert.equal(dispatched[1].app,undefined);assert.equal(dispatched[1].pid,42);assert.equal(dispatched[1].window,'PUBLIC_WINDOW');
  assert.equal(dispatched[3].app,undefined);assert.equal(dispatched[3].pid,43);assert.equal(dispatched[3].window,undefined);
});
test('existing-profile browser grant belongs only to an explicitly approved preparation client',async t=>{
  const f=await fixture(t);
  await f.call.execute('apps',{name:'list_apps',arguments:{},goal:'PUBLIC'});
  await f.call.execute('browser',{name:'browser_prepare',arguments:{pid:42,window_id:7,strategy:{kind:'existing_profile'}},goal:'PUBLIC attach current browser'});
  assert.deepEqual(f.events.filter(e=>e.name==='start').map(e=>e.options.existingProfile),[false,true]);
});

test('component installation must follow a preview and rejection cannot fall back to a legacy tool',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.call.execute('install-before-preview',{name:'install_extension',arguments:{name:'perception',confirm:true},goal:'PUBLIC'}),/预览/);
  assert.equal(f.events.length,0);
  await f.call.execute('preview',{name:'install_extension',arguments:{name:'perception'},goal:'PUBLIC preview'});
  await f.call.execute('install-after-preview',{name:'install_extension',arguments:{name:'perception',confirm:true},goal:'PUBLIC approved installation'});
  assert.ok(f.events.filter(e=>e.name==='desktopConfirmTool')[1].args.componentPlan.includes('PUBLIC_RESULT'));
  const denied=await fixture(t,{approve:false});
  await assert.rejects(denied.call.execute('deny',{name:'list_apps',arguments:{},goal:'PUBLIC'}));
  const legacy=denied.access.tools().find(t=>t.name==='desktop_list_apps');
  await assert.rejects(legacy.execute('fallback',{}),/另一条工具路径/);
});


test('all published output schemas compile with the upstream Rust format sanitizer',()=>{
  const validator=new SanitizingJsonSchemaValidator();
  for(const tool of catalog.tools)if(tool.outputSchema)assert.equal(typeof validator.getValidator(tool.outputSchema),'function',tool.name);
});

test('snapshot and capture references retain app targets for app-scoped approval reuse', async t => {
  const root=await mkdtemp(join(tmpdir(),'pupu-snapshot-approval-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const target={pid:42,bundleId:'example.fixture',windowId:7,launchDate:1};
  const approvals=[];
  const access=new FullComputerUse(root,async(name,args)=>{
    if(name==='desktopConfirmTool'){approvals.push(args);return {approved:true,targets:args.arguments.pid===43?[]:[target]};}
    return true;
  },()=>({start:async()=>{},close:async()=>{},call:async(name)=>({content:[{type:'text',text:'fixture'}],structuredContent:name==='get_window_state'?{snapshot_id:'s00000001',capture_id:'capture-fixture'}:{}})}));
  t.after(()=>access.closeControl());
  const call=access.tools('fixture-provider').find(tool=>tool.name==='desktop_call');
  await call.execute('read',{name:'get_window_state',arguments:{pid:42,window_id:7},goal:'Read fixture'});
  await call.execute('token',{name:'click',arguments:{element_token:'s00000001:1'},goal:'Different goal and element'});
  assert.deepEqual(approvals[1].knownTargets,[target]);
  await call.execute('capture',{name:'click',arguments:{capture_id:'capture-fixture',pid:42,window_id:7,x:1,y:2},goal:'Pixel fixture'});
  assert.deepEqual(approvals[2].knownTargets,[target]);
  access.catalogBindings.set('shared-session',[target]);
  await call.execute('explicit-other',{name:'get_window_state',arguments:{pid:43,window_id:8,session:'shared-session'},goal:'Different explicit app'});
  assert.deepEqual(approvals[3].knownTargets,[],'explicit new app must not inherit old session target');
});

test('native-approved named actions bind to one process and reject unverified or conflicting selectors', () => {
  const targets = [{pid:42,appSelectors:['PUBLIC_APP']}];
  assert.deepEqual(bindApprovedApps({app:'PUBLIC_APP',steps:[{tool:'type_text',args:{app:'PUBLIC_APP',text:'PUBLIC'}}]}, targets),
    {pid:42,steps:[{tool:'type_text',args:{pid:42,text:'PUBLIC'}}]});
  assert.throws(() => bindApprovedApps({app:'OTHER'}, targets), /唯一/);
  assert.throws(() => bindApprovedApps({app:'PUBLIC_APP',pid:99}, targets), /不一致/);
  assert.throws(() => bindApprovedApps({app:'PUBLIC_APP'}, [...targets,{pid:99,appSelectors:['PUBLIC_APP']}]), /唯一/);
});

test('localized native denial stops all tool paths using stable codes, while validation can be corrected', async t => {
  for (const message of ['Not approved', 'No autorizado', 'Não autorizado', '許可されませんでした', '허용되지 않았어요']) {
    const native = Object.assign(new Error(message), { code: 'desktop_denied' });
    assert.equal(desktopPermissionStopped(new Error('wrapper', { cause: native })), true);
    const root = await mkdtemp(join(tmpdir(), 'pupu-localized-denial-')); t.after(() => rm(root, {recursive:true, force:true}));
    let hostCalls = 0;
    const access = new FullComputerUse(root, async () => { hostCalls++; throw native; });
    t.after(() => access.closeControl());
    const tools = access.tools('fixture');
    await assert.rejects(tools.find(t => t.name === 'desktop_open_app').execute('open', {bundleId:'example.fixture'}));
    await assert.rejects(tools.find(t => t.name === 'desktop_list_apps').execute('fallback', {}), /另一条工具路径/);
    assert.equal(hostCalls, 1);
  }
  assert.equal(desktopPermissionStopped(new Error('No click action on this element')), false);
});

test('ending a legacy control session does not leave later desktop_call operations aborted', async t => {
  const f = await fixture(t);
  await f.call.execute('before-control', { name: 'list_windows', arguments: { pid: 42 }, goal: 'PUBLIC before control' });
  await f.access.closeControl();
  await f.call.execute('after-control', { name: 'list_windows', arguments: { pid: 42 }, goal: 'PUBLIC after control' });
  assert.equal(f.events.filter(e => e.name === 'dispatch' && e.tool === 'list_windows').length, 2);
});

test('scheduled tasks redirect opaque run_script to structured tools without approval or dispatch', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-scheduled-script-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let hostCalls = 0, launches = 0;
  const access = new FullComputerUse(root, async () => { hostCalls++; throw Error('must not ask approval'); }, () => { launches++; throw Error('must not launch'); });
  const call = access.tools('fixture', { files: { guard: async p => p }, imagesSupported: false }).find(tool => tool.name === 'desktop_call');
  const result = await scheduledContext.run({}, () => call.execute('script', { name: 'run_script', arguments: { script: 'return 1' }, goal: 'PUBLIC scheduled read' }));
  const value = JSON.parse(result.content[0].text);
  assert.equal(value.status, 'structured_tools_required');
  assert.equal(value.actionPerformed, false);
  assert.match(value.next, /desktop_begin_control|run_steps/);
  assert.equal(hostCalls, 0); assert.equal(launches, 0); assert.equal(access.state().phase, 'ready');
});

test('pre-dispatch target resolution failures retain actionable cause and never launch a driver', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-target-error-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const code of ['desktop_app_not_found', 'desktop_app_ambiguous', 'desktop_parameters', 'desktop_target']) {
    let launched = false;
    const access = new FullComputerUse(root, async () => { throw Object.assign(new Error('PUBLIC_TARGET_DETAIL'), { code }); }, () => { launched = true; throw Error('must not launch'); });
    try {
      await assert.rejects(access.perform('list_windows', {}, 'fixture', { provider: 'fixture' }), error => {
        assert.equal(error.code, code); assert.equal(error.cause.code, code);
        assert.match(error.message, /PUBLIC_TARGET_DETAIL/); assert.match(error.message, /未执行/); return true;
      });
      assert.equal(launched, false); assert.equal(access.catalogRevoked, true);
    } finally { await access.closeControl(); }
  }
});
