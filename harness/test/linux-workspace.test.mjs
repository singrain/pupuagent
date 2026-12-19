import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,symlink,link,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LinuxFiles} from '../store/linux-files.mjs';
import {LinuxSpaces} from '../store/linux-spaces.mjs';
import {Spaces} from '../store/spaces.mjs';
import {LinuxAccess} from '../store/linux-access.mjs';
import {packageRequest, installPackage} from '../tool/linux-packages.mjs';
import {LinuxCommands} from '../tool/linux-commands.mjs';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(),'linux-files-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const files = await new LinuxFiles(root).init();
  const secrets = join(root,'linux-model.json');
  await writeFile(secrets,'private');
  const execute = (name,args)=>files.tools().find(tool=>tool.name===name).execute('id',args);
  return {root,files,secrets,execute,workspace:files.workspace};
}

test('Linux file operations share one root and reject traversal, hard links and symbolic links',async t=>{
  const {root,files,workspace,secrets,execute}=await setup(t);
  await execute('file_write',{path:'sub/notes.md',content:'hello'});
  await execute('file_edit',{path:'sub/notes.md',edits:[{oldText:'hello',newText:'world'}]});
  await execute('file_move',{from:'sub/notes.md',to:'moved.md'});
  assert.match((await execute('file_read',{path:'moved.md'})).content[0].text,/world/);
  await symlink(root,join(workspace,'outside'));
  await link(secrets,join(workspace,'linked'));
  for(const path of ['../linux-model.json','outside/linux-model.json','linked',secrets]) {
    await assert.rejects(execute('file_read',{path}));
    await assert.rejects(execute('file_write',{path,content:'bad'}));
  }
  assert.equal(await readFile(secrets,'utf8'),'private');
  await assert.rejects(new LinuxFiles(root).init(root));
  await assert.rejects(new LinuxFiles(root).init('/'));
  assert.deepEqual(files.roots,[workspace]);
});

test('Linux space grants are rechecked after registration',async t=>{
  const {root,files,workspace,execute}=await setup(t);
  await execute('file_write',{path:'board/index.html',content:'<title>Board</title><script src="a.js"></script>'});
  await execute('file_write',{path:'board/a.js',content:'document.title="test"'});
  const spaces = new Spaces(root);
  spaces.files=files;
  await spaces.init();
  await assert.rejects(spaces.add({path:'..'}));
  const {item} = await spaces.add({path:'board'});
  assert.equal(item.title,'Board');
  assert.deepEqual((await spaces.bundle(item.id)).files.map(f=>f.path),['index.html','a.js']);
  assert.equal((await spaces.remoteList())[0].path,undefined);
  await rm(join(workspace,'board'),{recursive:true});
  await symlink(root,join(workspace,'board'));
  await assert.rejects(spaces.bundle(item.id));
  await assert.rejects(spaces.preview(item.id));
});

test('Linux commands need an explicit decision every time, without a host fallback',async t=>{
  const {files,execute}=await setup(t);
  await execute('file_write',{path:'a.txt',content:'one\ntwo\n'});
  const prompts=[];
  const commands = new LinuxCommands(files,async arg=>{prompts.push(arg); return prompts.length===2;});
  commands.shell=false;
  const run = (command,extra={})=>commands.tools()[0].execute('id',{cwd:'.',reason:'count lines',command,...extra});
  await assert.rejects(run('pwd',{execution:'host'}));
  await assert.rejects(run('pwd',{cwd:'..'}));
  await assert.rejects(run('pwd; echo bad'));
  await assert.rejects(run('wc -l a.txt'),/授权/);
  const result=await run('wc -l a.txt');
  assert.equal(JSON.parse(result.content[0].text).stdout,'2');
  await assert.rejects(run('wc -l a.txt'),/授权/);
  assert.equal(prompts.length,3);
});

test('Linux launcher permits offline code, separates writes and withholds host data', {skip:process.platform !== 'linux'}, async t=>{
  const {files,secrets,workspace}=await setup(t);
  const commands = new LinuxCommands(files,async()=>true);
  if (!commands.shell) return t.skip('No supported isolated backend');
  const run = async (command,mode='read') => JSON.parse((await commands.tools()[0].execute('id',{cwd:'.',reason:'checks',command,mode})).content[0].text);
  assert.equal((await run('echo bad > a')).exitCode !== 0,true);
  assert.equal((await run('echo yes > a','write')).exitCode,0);
  assert.equal(await readFile(join(workspace,'a'),'utf8'),'yes\n');
  assert.notEqual((await run('cat '+secrets)).exitCode,0);
  const nodeResult = await run('node -e "console.log(42)"');
  assert.equal(nodeResult.exitCode,0,`node failed: ${nodeResult.stderr}`);
  assert.equal(nodeResult.stdout.trim(),'42');
  if (commands.packages) {
    assert.equal((await run('python3 -c "print(1+1)"')).stdout.trim(),'2');
    assert.notEqual((await run('python3 -c "import socket;socket.socket()"')).exitCode,0);
  }
  await link(secrets,join(workspace,'linked'));
  await assert.rejects(run('cat linked'),/链接/);
});

test('admin roots persist, reject protected paths, and revocation applies to held tools without deleting files', async t=>{
  const {root,files,execute,workspace}=await setup(t);
  const authority = () => true;
  const access = await new LinuxAccess(files,()=>null).init();
  for (const path of [root, workspace, '../secret', '/etc','/','a/b']) {
    await assert.rejects(access.manage({action:'add',path},authority));
  }
  await assert.rejects(access.manage({action:'add',path:'reports'},()=>false));
  const extra = (await access.manage({action:'add',path:'reports'},authority)).roots[1];
  await assert.rejects(execute('file_move',{from:extra,to:join(workspace,'other')}),/WORKSPACE_INVALID/);
  const note = join(extra,'note');
  await execute('file_write',{path:note,content:'hello'});
  const tools = files.tools();
  const restored = await new LinuxFiles(root).init();
  assert.equal(await restored.guard(note),note);
  await access.manage({action:'remove',path:extra},authority);
  await assert.rejects(tools.find(t=>t.name==='file_read').execute('x',{path:note}));
  assert.equal(await readFile(note,'utf8'),'hello');
  assert.deepEqual((await new LinuxFiles(root).init()).roots,[workspace]);
});

test('an operator can share subfolders but a replaced directory loses authorization',async t=>{
  const {root}=await setup(t);
  const parent=await mkdtemp(join(tmpdir(),'linux-share-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const a=join(parent,'a'), b=join(parent,'b');
  await mkdir(a); await mkdir(b);
  const files=await new LinuxFiles(root).init(undefined,parent);
  await assert.rejects(files.change('add',parent,()=>true));
  await files.change('add',a,()=>true);
  assert.equal(await files.guard(a),a);
  await assert.rejects(files.guard(b));
  await rm(a,{recursive:true}); await symlink(b,a);
  await assert.rejects(files.guard(a));
  assert.equal((await new LinuxFiles(root).init(undefined,parent)).roots.length,1);
});

test('command consent survives restart, scoped by directory, mode and binding with explicit revocation',async t=>{
  const {root,files,workspace}=await setup(t);
  let decision='always', owner='weixin:A', prompts=0;
  const auth=()=>({owner,authorized:()=>true,confirm:async()=>{prompts++; return decision;}});
  let access=await new LinuxAccess(files,auth).init();
  const request={root:workspace,cwd:workspace,mode:'read',reason:'reason',command:'private-text'};
  const run=async()=>({exitCode:0});
  await access.execute(request,null,run);
  decision=false;
  access=await new LinuxAccess(await new LinuxFiles(root).init(),auth).init();
  await access.execute({...request,command:'another'},null,run);
  assert.equal(prompts,1);
  for(const mode of ['write','install']) await assert.rejects(access.execute({...request,mode},null,run));
  owner='weixin:B';
  await assert.rejects(access.execute(request,null,run));
  owner='weixin:A';
  const id=access.snapshot().grants[0].id;
  await access.manage({action:'revoke',id},()=>true);
  await assert.rejects(access.execute(request,null,run));
  assert.doesNotMatch(JSON.stringify(access.snapshot()),/private-text|weixin:A/);
  assert.ok(access.events.some(e=>e.action==='denied'));
  decision='always';
  await access.execute({...request,mode:'install'},null,run);
  assert.equal(access.grants.length,0);
});

test('untrusted package arguments, alternate sources and bad checksums never reach unpack',async t=>{
  const {files,workspace}=await setup(t);
  for (const bad of ['npm install a','npm install a@1.0.0; ls','pip install git+https://example.org','pip install ../a==1.0'])
    assert.throws(()=>packageRequest(bad));
  const spec=packageRequest('npm install demo@1.0.0');
  for (const url of ['https://localhost/a','https://registry.npmjs.org/demo.tgz']) {
    const fetcher=async target=>target.href.endsWith('tgz') ? new Response('bad') : Response.json({dist:{tarball:url}});
    await assert.rejects(installPackage(files,workspace,spec,new AbortController().signal,fetcher),/PACKAGE_SOURCE|PACKAGE_DIGEST/);
  }
});

test('revoking a grant cancels an active operation and invalidates pending confirmation',async t=>{
  const {files,workspace}=await setup(t);
  let waiting;
  const auth=()=>({owner:'web-1',authorized:()=>true,confirm:()=>waiting ?? 'always'});
  const access=await new LinuxAccess(files,auth).init();
  const req={root:workspace,cwd:workspace,mode:'write',command:'example',reason:'test'};
  const start=Promise.withResolvers();
  const running=access.execute(req,null,signal=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
    start.resolve();
  }));
  await start.promise;
  const check=assert.rejects(running,/cancelled/);
  const answer=Promise.withResolvers();
  waiting=answer.promise;
  const pending=access.execute({...req,mode:'read'},null,async()=>assert.fail('stale consent'));
  await access.manage({action:'revoke',id:access.grants[0].id},()=>true);
  answer.resolve(true);
  await assert.rejects(pending,/WORKSPACE_CHANGED/);
  await check;
});

test('Linux space writes are isolated, serialized and checked against current grants', async t => {
  const {root,files,workspace} = await setup(t);
  const registry = await new Spaces(root).init();
  registry.files = files;
  const triggered = [];
  const center = {enabled:() => true};
  const service = new LinuxSpaces(registry,center,{
    trigger:async id => { triggered.push(id); return {ok:true}; },
  });
  const send = body => service.request(body,()=>true);
  const dir = join(workspace,'test');
  await mkdir(dir);
  await writeFile(join(dir,'index.html'),'<h1>Test</h1>');
  await writeFile(join(dir,'pupu.json'),JSON.stringify({tasks:['daily']}));
  const {spaceId} = await send({action:'import',path:'test'});
  assert.deepEqual((await service.bundle(spaceId)).taskIds,['daily']);
  const task = {action:'trigger',taskId:'daily',spaceId};
  await assert.rejects(send(task));
  task.confirmed = true;
  await assert.rejects(service.request(task,()=>false));
  await send(task);
  await writeFile(join(dir,'pupu.json'),'{}');
  assert.deepEqual((await service.bundle(spaceId)).taskIds,[]);
  await assert.rejects(send(task),/SPACE_TASK_DENIED/);
  assert.deepEqual(triggered,['daily']);
  const save = {action:'save',spaceId,storageRevision:0,storage:[['filter','one']]};
  const results = await Promise.allSettled([send(save),send(save)]);
  assert.equal(results[0].value.storageRevision,1);
  assert.match(results[1].reason.message,/SPACE_CONFLICT/);
  assert.deepEqual(await send({...save,retry:true}),{storageRevision:1});
  await assert.rejects(send({...save,retry:true,storage:[['filter','different']]}),/SPACE_CONFLICT/);
  assert.deepEqual((await service.bundle(spaceId)).storage,save.storage);
  await assert.rejects(send({...save,storage:[['a','1'],['a','2']]}),/SPACE_QUOTA/);
  await assert.rejects(send({...save,storage:[['a','x'.repeat(164000)]]}),/SPACE_QUOTA/);
  const other = await send({action:'create',title:'Other',html:'<title>Other</title>'});
  assert.deepEqual((await service.bundle(other.spaceId)).storage,[]);
  center.enabled = id => id !== 'files';
  await assert.rejects(service.preview(spaceId));
  await assert.rejects(service.bundle(spaceId));
  center.enabled = () => true;
  await send({action:'remove',spaceId:other.spaceId});
  assert.equal(await readFile(join(dir,'index.html'),'utf8'),'<h1>Test</h1>');
  await rm(dir,{recursive:true});
  await symlink(root,dir);
  await assert.rejects(send({...save,storageRevision:1}));
  await assert.rejects(service.bundle(spaceId));
});
