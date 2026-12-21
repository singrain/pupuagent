import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LinuxExtensions } from '../linux-extensions.mjs';
import { linuxMcpPolicy } from '../linux-mcp.mjs';
import { McpServers } from '../mcp-servers.mjs';
import { Skills } from '../store/skills.mjs';
import { AbilityCenter } from '../channels/ability-center.mjs';
import { ScheduledExecution } from '../scheduler/scheduled-execution.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';

const news = { id:'news', kind:'mcp', url:'https://example.org/mcp' };
const skill = { id:'daily', kind:'skill', repo:'owner/daily' };
async function fixture(t, options = {}) {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'linux-ext-'));
  if (!options.root) t.after(() => rm(root, {recursive:true, force:true}));
  const center = new AbilityCenter(root);
  await center.init();
  const skills = await new Skills(root).init();
  const mcp = new McpServers(root, { ...linuxMcpPolicy, fetch:async (url, init) => {
    assert.equal(url.href, news.url);
    if (init.method !== 'POST') return new Response(null, {status:405});
    const {method, id, params} = JSON.parse(init.body);
    if (id == null) return new Response(null, {status:202});
    const result = {
      initialize:{ protocolVersion:params?.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'fixture',version:'1'} },
      'tools/list':{ tools:[{name:'latest', annotations:{readOnlyHint:true}, inputSchema:{type:'object'}}] },
      'tools/call':{content:[{type:'text',text:'daily news'}]},
    }[method];
    return Response.json({jsonrpc:'2.0', id, result});
  } });
  await mcp.init();
  t.after(() => mcp.closeAll());
  let revision = 0;
  const ext = new LinuxExtensions({ center, skills, mcp,
    authority:() => ({authorized:() => true, confirm:async () => true}),
    external:async () => [...mcp.list().map(s => ({...s, id:'mcp:' + s.id, serverId:s.id})),
      ...(await skills.list()).map(s => ({...s, id:'skill:' + s.id, kind:'skill'}))],
    download:async () => ({
      files:[{path:'SKILL.md', text:'guide ' + ++revision}, ...(revision === 1 ? [{path:'old.md',text:'old'}] : [])],
      listing:[{path:'SKILL.md'}],
    }),
    ...options,
  });
  await ext.start();
  t.after(() => ext.close());
  const engine = new PiEngine({abilities:center, hostPlatform:'linux'});
  Object.assign(engine, {mcp, skills, extensions:ext});
  const tools = options => engine.collectTools({}, {options});
  const change = (item, action) => ext.request({...item, action}, 'owner', () => true, async () => true);
  return {root, ext, mcp, engine, tools, change, skills};
}

test('Linux rejects local processes, private endpoints and stored unsafe connections', async t => {
  const {mcp} = await fixture(t);
  const rejected = [{type:'stdio',command:'example'}, ...['http://localhost','https://[::1]', 'https://10.0.0.1',
    'https://user:pass@example.org', 'https://0x7f000001', 'https://169.254.169.254'].map(url => ({type:'remote', url}))];
  for (const source of rejected) await assert.rejects(mcp.add({id:'bad', source}), /MCP_BAD/);
  await writeFile(mcp.path, JSON.stringify({servers:rejected.map(source => ({id:'bad', source}))}));
  await mcp.init();
  assert.deepEqual(mcp.list(), []);
});

test('chat cannot self-approve, revoked access and stale Web previews cannot change state', async t => {
  const {ext, change} = await fixture(t, {authority:() => ({authorized:() => true, confirm:async () => false})});
  const input = {...news, action:'install', confirmed:true};
  const denied = await ext.tools({}).find(tool => tool.name === 'extension_manage').execute('1', input);
  assert.match(denied.content[0].text, /EXT_DENIED/);
  let valid = true;
  await assert.rejects(ext.request(input, null, () => valid, async () => { valid = false; return true; }), /ADMIN_REQUIRED/);
  const {token} = await ext.request(input, 'a', () => true);
  const apply = owner => ext.request({action:'apply', token}, owner, () => true);
  await assert.rejects(apply('b'), /EXT_CHANGED/);
  await change(skill, 'install');
  await assert.rejects(apply('a'), /EXT_CHANGED/);
  assert.equal(ext.list().length, 1);
});

test('real MCP transport discovers, restores and invokes enabled tools in scheduled turns', async t => {
  const {change, root, tools} = await fixture(t);
  assert.equal((await change(news, 'install')).enabled, false);
  const latest = tools => tools({taskId:'nightly'}).find(tool => tool.name === 'mcp__news__latest');
  assert.deepEqual((await change(news, 'test')).tools, ['mcp__news__latest']);
  assert.equal(latest(tools), undefined);
  await change(news, 'enable');
  for (const flags of [{taskId:'nightly'}, {background:true}, {delegated:true}, {plan:true}, {notification:true}])
    assert.ok(!tools(flags).some(tool => tool.name === 'extension_manage'));
  assert.ok(!tools({plan:true}).some(tool => tool.name.startsWith('mcp__')));
  const restarted = await fixture(t, {root});
  const held = latest(restarted.tools);
  const runtime = new ScheduledExecution({id:'nightly', dueAt:Date.now()}, async () => {});
  const result = await runtime.tool(held, '1', {}, () => held.execute('1', {}));
  assert.match(result.content[0].text, /daily news/);
  assert.deepEqual(runtime.data.records, {});
  await restarted.change(news, 'disable');
  assert.equal(latest(restarted.tools), undefined);
  await assert.rejects(async () => held.execute('2', {}), /ABILITY_DISABLED/);
  await restarted.change(news, 'remove');
  assert.deepEqual(restarted.ext.list(), []);
});

test('Skill updates replace old files and need a fresh enable decision', async t => {
  const {engine, skills, change, tools} = await fixture(t);
  await change(skill, 'install');
  assert.equal(await engine.skillFor(skill.id), null);
  await change(skill, 'enable');
  assert.equal(await engine.skillFor(skill.id), 'guide 1');
  const help = tools({taskId:'nightly'}).find(tool => tool.name === 'capability_help');
  const runtime = new ScheduledExecution({id:'nightly',dueAt:Date.now()},async()=>{});
  const guide = () => runtime.tool(help,'lookup',{skill:skill.id},()=>help.execute('lookup',{skill:skill.id}));
  assert.match((await guide()).content[0].text,/guide 1/);
  await change(skill, 'update');
  assert.doesNotMatch((await guide()).content[0].text,/guide 1/);
  assert.equal(await engine.skillFor(skill.id), null);
  assert.doesNotMatch(JSON.stringify(await skills.files(skill.id)), /old.md/);
  await change(skill, 'enable');
  assert.equal(await engine.skillFor(skill.id), 'guide 2');
  await change(skill, 'remove');
  assert.equal(await engine.skillFor(skill.id), null);
});

test('a failed call is not repeated and recovery ignores disabled connections', async t => {
  const {ext, mcp, change, tools} = await fixture(t);
  await change(news, 'install');
  await change(news, 'enable');
  const tool = tools({}).find(item => item.name === 'mcp__news__latest');
  let attempts = 0;
  mcp.sessions.get('news').client.callTool = async () => { attempts++; throw Error('lost response'); };
  await assert.rejects(tool.execute('1', {}), /MCP_CALL_FAILED/);
  assert.equal(mcp.list()[0].status, 'error');
  assert.equal(ext.list()[0].status, 'error');
  await ext.restore();
  assert.equal(mcp.list()[0].status, 'ready');
  await assert.rejects(tool.execute('2', {}), /MCP_NOT_CONNECTED/);
  assert.equal(attempts, 1);
  await change(news, 'disable');
  await ext.restore();
  assert.equal(mcp.list()[0].status, 'idle');
});

test('search keeps only supported sources, and an unprivileged turn cannot propose changes', async t => {
  const {tools, ext} = await fixture(t, {authority:() => null, search:async () => ({failed:[], results:[
    {kind:'mcp', suggestedId:'shell', source:{type:'stdio'}},
    {kind:'mcp', suggestedId:'internal', source:{type:'remote',url:'https://10.0.0.1'}},
    {kind:'mcp', suggestedId:'news', source:{type:'remote',url:news.url}},
    {kind:'skill', repo:skill.repo, skillId:skill.id},
  ]})});
  assert.ok(!tools({remoteUser:true}).some(tool => tool.name === 'extension_manage'));
  const {results} = await ext.request({action:'search', query:'news'}, 'device', () => true);
  assert.deepEqual(results.map(r => r.id), ['news','daily']);
});

test('always allow persists per binding and source, excludes removal and supports revocation', async t => {
  const {ext, root} = await fixture(t);
  const owner = 'channel:weixin:one';
  const deny = async () => false;
  await ext.request({...news, action:'install'}, owner, () => true, async () => 'always');
  const {ext:restored} = await fixture(t, {root});
  const act = (action, who = owner, confirm = deny) => restored.request({...news, action, trust:true}, who, () => true, confirm);
  assert.equal((await act('enable')).enabled, true);
  assert.equal((await act('test')).tools.length, 1);
  await assert.rejects(act('disable','channel:weixin:two'), /EXT_DENIED/);
  await assert.rejects(act('remove'), /EXT_DENIED/);
  await act('revoke', owner, async () => true);
  await assert.rejects(act('disable'), /EXT_DENIED/);
});

test('Web trust must come from the preview decision, and updated Skills get fresh consent', async t => {
  const {ext} = await fixture(t);
  const web = input => ext.request(input, 'web', () => true);
  const {token} = await web({...skill, action:'install'});
  await web({action:'apply', token, trust:true});
  assert.equal((await web({...skill,action:'enable'})).trusted,true);
  const update = await web({...skill,action:'update'});
  assert.equal(update.trusted,false);
  await web({action:'apply', token:update.token});
  assert.equal((await web({...skill,action:'enable'})).trusted,false);
});

test('MCP HTTP failures keep status without returning upstream bodies', async t => {
  const {mcp, change} = await fixture(t);
  mcp.policy.fetch = async () => new Response('private detail', {status:522});
  await change(news, 'install');
  await assert.rejects(change(news, 'enable'), {message:'EXT_HTTP_522'});
});

test('Windows reloads enabled MCP tools and Skill guides and respects live disable', async t=>{
  const {change,tools,engine,root} = await fixture(t);
  engine.store.hostPlatform = 'windows';
  await change(skill,'install');
  assert.equal(await engine.skillFor(skill.id),null);
  await change(skill,'enable');
  const help = tools({}).find(tool=>tool.name==='capability_help');
  assert.match(JSON.stringify(await help.execute('read',{skill:skill.id})),/guide 1/);
  await change(news,'install');
  await change(news,'enable');
  const restored = await fixture(t,{root});
  restored.engine.store.hostPlatform = 'windows';
  const live = restored.tools({}).find(tool=>tool.name==='mcp__news__latest');
  assert.match(JSON.stringify(await live.execute('1',{})),/daily news/);
  assert.ok(!restored.tools({plan:true}).some(tool=>tool.name.startsWith('mcp__')));
  await restored.change(news,'disable');
  await assert.rejects(async ()=>live.execute('2',{}),/ABILITY_DISABLED|MCP_NOT_CONNECTED/);
  await change(skill,'disable');
  assert.equal(await engine.skillFor(skill.id),null);
});

test('Windows startup publishes extensions before slow MCP connections finish', {timeout:3000}, async t=>{
  const {root,change} = await fixture(t);
  await change(news,'install');
  await change(news,'enable');
  let release;
  const pending = new Promise(resolve=>{release=resolve;});
  const ext = new LinuxExtensions({
    skills:{root}, center:{enabled:()=>true,registerExternal:rows=>{published=rows;}},
    external:async()=>[news],
    mcp:{list:()=>[news],connect:()=>pending,closeAll:async()=>{}},
  });
  let published;
  t.after(()=>ext.close());
  await ext.start({background:true});
  assert.deepEqual(published,[news]);
  release();
  await ext.queue;
});
