import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Type } from '@earendil-works/pi-ai';
import { capabilityCatalog, capabilityHelp, capabilityPrompt, capabilitySummary, capabilityText, validateCapabilityExamples } from '../tool/capabilities.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
import { AppStore } from '../store.mjs';
import { FileAccess } from '../store/files.mjs';
import { CommandAccess } from '../tool/commands.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { FullComputerUse } from '../computer/computer-full.mjs';
import { CodexTasks } from '../channels/codex-tasks.mjs';
import { Companion } from '../agent/companion.mjs';
import { createTaskContinuation } from '../agent/task-continuation.mjs';
const tool={name:'future_public_feature',label:'未来公开能力',description:'新增公开测试能力，不执行真实操作',parameters:Type.Object({value:Type.String()}),execute:async()=>{throw Error('MUST_NOT_EXECUTE');}};
const config={provider:'deepseek',model:'deepseek-chat'};
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'pupu-capabilities-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new AppStore(root);await store.init();const engine=new PiEngine(store);await engine.init();
 const workspace=join(root,'public-project');await mkdir(workspace);let hostCalls=0;const host=async()=>{hostCalls++;throw Error('NO_HOST_CALL_IN_DISCOVERY');};
 engine.files=new FileAccess(join(root,'private'));engine.commands=new CommandAccess(engine.files,host);engine.desktop=new FullComputerUse(root,host);engine.scheduler=new Scheduler(root);engine.codexTasks=new CodexTasks(root,{files:engine.files,host});
 return{root,workspace,store,engine,hostCalls:()=>hostCalls};
}
test('unknown future tools enter discovery, schema help, revision and human summary automatically without executing',async()=>{
 let current=[];const help=capabilityHelp(()=>[...current,help],()=>({mode:'用户对话',imagesSupported:false}));
 const before=JSON.parse((await help.execute('before',{})).content[0].text);current=[tool];
 const after=JSON.parse((await help.execute('after',{})).content[0].text);assert.notEqual(before.revision,after.revision);assert.ok(after.tools.some(entry=>entry.name===tool.name));
 const detail=JSON.parse((await help.execute('detail',{tool:tool.name})).content[0].text);assert.deepEqual(detail.tool.parameters,tool.parameters);
 const catalog=capabilityCatalog(current);assert.match(capabilityText({authorizedFolders:[],capabilities:capabilitySummary(catalog)}),/未来公开能力/);
 current=[];const unavailable=await help.execute('removed',{tool:tool.name});assert.equal(unavailable.isError,true);assert.ok(!unavailable.content[0].text.includes('MUST_NOT_EXECUTE'));
});
test('optional broken examples are rejected by CI checks but cannot take all runtime chat down',()=>{
 const broken={...tool,usage:{examples:[{arguments:{value:42}}]}};
 // PI can coerce numbers to strings, so use a missing required parameter to test actual rejection.
 broken.usage.examples[0].arguments={};assert.throws(()=>validateCapabilityExamples([broken]));
 const docs=capabilityCatalog([broken]);assert.equal(docs.tools[0].usage.examples.length,0);assert.match(docs.tools[0].usage.warning,/schema/);
});
test('actual module definitions drive overview; changing grants or tools refreshes both model and human entry without host calls',async t=>{
 const f=await fixture(t);const before=await f.engine.capabilityInfo(config);
 assert.ok(before.tools.includes('desktop_call'));assert.ok(before.tools.includes('codex_task'));assert.ok(before.tools.includes('capability_help'));assert.ok(!before.tools.includes('file_write'));
 await f.engine.files.setRoots([f.workspace]);const granted=await f.engine.capabilityInfo(config);assert.ok(granted.tools.includes('file_write'));assert.notEqual(before.capabilities.revision,granted.capabilities.revision);
 const controller=createTaskContinuation();try { validateCapabilityExamples(f.engine.collectTools(config,{continuationTool:controller.tool})); } finally {controller.dispose();}
 const original=f.engine.network.tools.bind(f.engine.network);f.engine.network.tools=()=>[...original(),tool];
 const next=await f.engine.capabilityInfo(config);assert.ok(next.tools.includes(tool.name));assert.notEqual(next.capabilities.revision,granted.capabilities.revision);
 const companion=new Companion(f.store,f.engine);const text=(await companion.send('我的能力')).text;
 assert.match(text,/电脑与浏览器操作/);assert.match(text,/Codex/);assert.match(text,/未来公开能力/);
 await f.engine.files.setRoots([]);const revoked=await f.engine.capabilityInfo(config);assert.ok(!revoked.tools.includes('file_write'));assert.equal(revoked.commands,false);assert.deepEqual(revoked.files,[]);assert.equal(f.hostCalls(),0);
});
test('the same effective filters apply to scheduled, collaboration and probe documentation, never revealing hidden tools',async t=>{
 const f=await fixture(t);await f.engine.files.setRoots([f.workspace]);
 const ordinary=await f.engine.capabilityInfo(config);const notification=await f.engine.capabilityInfo(config,{notification:true});const task=await f.engine.capabilityInfo(config,{taskId:'public-task'});
 assert.ok(ordinary.tools.includes('desktop_call'));assert.ok(!notification.tools.includes('desktop_call'));assert.ok(!notification.tools.includes('remember_fact'));assert.ok(notification.tools.includes('file_write'));assert.ok(notification.tools.includes('codex_task'));assert.ok(!notification.tools.includes('codex_configure'));assert.deepEqual(notification.network,[]);assert.equal(notification.scheduler,false);
 assert.ok(task.tools.includes('current_time'));assert.ok(!task.tools.includes('schedule_task'));assert.ok(!task.tools.includes('desktop_call'));
 const tools=f.engine.collectTools(config,{options:{notification:true}});const help=tools.find(t=>t.name==='capability_help');const hidden=await help.execute('hidden',{tool:'desktop_call'});assert.equal(hidden.isError,true);assert.ok(!hidden.content[0].text.includes('Record'));
 const probe=f.engine.runtimeInfo(config,{probe:true});assert.deepEqual(probe.tools,[]);assert.equal(probe.commands,false);assert.deepEqual(probe.network,[]);
 assert.equal(f.hostCalls(),0);
});
test('selection guidance is concise and never claims removed providers or tools are available',()=>{
 const prompt=capabilityPrompt(capabilityCatalog([tool]));assert.ok(prompt.includes('capability_help'));assert.ok(!prompt.includes('先用 weather_query'));assert.ok(!prompt.includes('委托Codex用 codex_task'));
});
test('用户说「迁移到空间」「装个技能」时，路由能把这两个词接到工具上',()=>{
 const spaces={name:'spaces_import',label:'导入空间',description:'注册空间',parameters:Type.Object({}),execute:async()=>{}};
 const skills={name:'skill_install',label:'安装 Skill',description:'装 skill',parameters:Type.Object({}),execute:async()=>{}};
 const prompt=capabilityPrompt(capabilityCatalog([spaces,skills]));
 // Tools are spaces_import / skill_install while users say space / skill.
 // Without the mapping the model can only guess.
 assert.ok(prompt.includes('迁移到空间'));
 assert.ok(prompt.includes('index.html'));
 assert.ok(prompt.includes('confirmed=true'));
});
