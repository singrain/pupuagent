import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,symlink,link,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LinuxFiles} from '../store/linux-files.mjs';
import {Spaces} from '../store/spaces.mjs';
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
