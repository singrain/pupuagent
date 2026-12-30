import {test} from 'node:test';
import assert from 'node:assert/strict';
import {link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspectSelection,windowsLocalTools} from '../tool/windows-local.mjs';

test('Windows local tools ask per operation and never accept scripts or model paths',async t=>{
  const root=await mkdtemp(join(tmpdir(),'Pupu local '));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'sample.txt');
  await writeFile(file,'abc');
  assert.deepEqual(await inspectSelection('list',root),{entries:[{name:'sample.txt',directory:false}],truncated:false});
  assert.equal((await inspectSelection('sha256',file)).sha256,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  await writeFile(file,'a\nb\n');
  assert.deepEqual(await inspectSelection('lines',file),{lines:2,bytes:4});
  const calls=[];
  const options={windowsAction:async action=>{calls.push(action);return null;}};
  for(const key of ['remoteUser','taskId','channel','delegated','background','plan','probe','notification']){
    assert.deepEqual(windowsLocalTools({...options,[key]:true}),[]);
  }
  const [inspect,window]=windowsLocalTools(options);
  await assert.rejects(inspect.execute('',{operation:'list',path:root}),/INVALID_OPERATION/);
  await assert.rejects(inspect.execute('',{operation:'shell'}),/INVALID_OPERATION/);
  await assert.rejects(window.execute('',{operation:'close'}),/INVALID_OPERATION/);
  for(const operation of ['list','list']) assert.ok((await inspect.execute('',{operation})).isError);
  assert.deepEqual(calls,['list','list']);
});

async function fixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(),'Pupu 工作 ')));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const root = join(base,'work');
  const protectedRoot = join(root,'private');
  await mkdir(protectedRoot,{recursive:true});
  await writeFile(join(protectedRoot,'secret.txt'),'private');
  await writeFile(join(root,'note.txt'),'a\n你好\nb\n');
  const calls = [];
  const options = {protectedRoot, windowsAction:async (operation,detail)=>{
    calls.push({operation,detail});
    return operation === 'workspace' ? root : true;
  }};
  const tools = windowsLocalTools(options);
  const use = (name,args,signal) => tools.find(tool=>tool.name===name).execute('',args,signal)
    .then(result=>JSON.parse(result.content[0].text));
  const query = (operation,path,query) => use('file_workspace',{operation,path,query});
  const save = (path,content,signal) => use('file_save_text',{path,content},signal);
  return {base,root,calls,options,query,save};
}

test('Windows grants last one foreground turn and saves require a distinct preview',async t=>{
  const {root,calls,options,query,save} = await fixture(t);
  assert.deepEqual((await query('list','.')).entries,[{name:'note.txt',directory:false}]);
  assert.equal((await query('read','note.txt')).text,'a\n你好\nb\n');
  assert.deepEqual((await query('find','note.txt','你好')).matches,[{line:2,text:'你好'}]);
  assert.equal((await query('lines','note.txt')).lines,3);
  assert.equal((await query('sha256','note.txt')).sha256.length,64);
  assert.equal((await save('结果.md','new')).saved,true);
  assert.equal((await save('结果.md','changed')).saved,true);
  assert.equal(await readFile(join(root,'结果.md'),'utf8'),'changed');
  assert.deepEqual(calls.map(c=>c.operation),['workspace','saveText','saveText']);
  assert.deepEqual(calls[2].detail,{path:join(root,'结果.md'),previous:'new',content:'changed'});
  await windowsLocalTools(options).find(t=>t.name==='file_workspace').execute('',{operation:'list',path:'.'});
  assert.equal(calls.length,4);
  for (const flag of ['remoteUser','taskId','channel','delegated','background','plan','probe','notification']) {
    assert.deepEqual(windowsLocalTools({...options,[flag]:true}),[]);
  }
});

test('Windows workspace rejects aliases, private data, invalid paths, binary data and executable writes',async t=>{
  const {root,base,query,save,calls} = await fixture(t);
  await writeFile(join(base,'outside.txt'),'outside');
  await link(join(base,'outside.txt'),join(root,'alias.txt'));
  await symlink(base,join(root,'redirect'),process.platform==='win32'?'junction':'dir');
  await writeFile(join(root,'bad.txt'),Buffer.from([255]));
  await writeFile(join(root,'big.txt'),Buffer.alloc(131073,65));
  for (const path of ['alias.txt','redirect/outside.txt','private/secret.txt','../outside.txt','C:/x.txt',
      'x:stream.txt','\\\\server\\share','/x.txt','NUL.txt','x./note.txt','.env','bad.txt','big.txt','a~1.txt']) {
    const result = await query('read',path);
    assert.ok(result.error,path);
    assert.ok(!JSON.stringify(result).includes(base));
    assert.ok((await save(path,'blocked')).error,path);
  }
  assert.ok((await save('a.cmd','blocked')).error);
  assert.ok((await save('a.txt','x'.repeat(131073))).error);
  assert.equal(calls.length,1);
  assert.equal(await readFile(join(base,'outside.txt'),'utf8'),'outside');
});

test('Windows save declines, cancellation and edits during approval never overwrite data',async t=>{
  const {root,options} = await fixture(t);
  const path = join(root,'note.txt');
  const controller = new AbortController();
  const tool = windowsLocalTools({...options,windowsAction:async (operation,detail)=>{
    if (operation==='workspace') return root;
    if (detail.content==='deny') return false;
    if (detail.content==='stop') controller.abort();
    else await writeFile(path,'other editor');
    return true;
  }}).find(t=>t.name==='file_save_text');
  const run = content=>tool.execute('',{path:'note.txt',content},controller.signal);
  assert.match((await run('deny')).content[0].text,/USER_DECLINED/);
  assert.match((await run('change')).content[0].text,/FILE_CHANGED/);
  await assert.rejects(run('stop'),{name:'AbortError'});
  assert.equal(await readFile(path,'utf8'),'other editor');
});

test('A refused Windows folder is not requested again during the same reply', async t=>{
  const {options} = await fixture(t);
  let prompts = 0;
  const tools = windowsLocalTools({...options,windowsAction:async ()=>{ prompts++; return null; }});
  for (const tool of tools.filter(item=>item.name.startsWith('file_'))) {
    const result = await tool.execute('',tool.name === 'file_workspace'
      ? {operation:'list',path:'.'} : {path:'report.md',content:'text'});
    assert.match(result.content[0].text,/USER_DECLINED/);
  }
  assert.equal(prompts,1);
});

test('A different directory at the selected path cannot inherit Windows access', async t=>{
  const {base,root,query,save} = await fixture(t);
  assert.equal((await query('lines','note.txt')).lines,3);
  await rename(root,join(base,'moved'));
  await mkdir(root);
  await writeFile(join(root,'note.txt'),'different folder');
  assert.ok((await query('read','note.txt')).error);
  assert.ok((await save('note.txt','changed')).error);
  assert.equal(await readFile(join(root,'note.txt'),'utf8'),'different folder');
});

test('Windows Codex reviews the exact project, executable and task before launching', async t=>{
  const {windowsCodex} = await import('../tool/windows-codex.mjs');
  const {base,root} = await fixture(t);
  const binary = join(base,'codex.exe');
  await writeFile(binary,'fixture only');
  const project = join(base,'project');
  await mkdir(project);
  let approved = false, closed = 0;
  const starts = [];
  const ask = async (operation,detail) => {
    if (operation==='codexProject') return project;
    assert.equal(operation,'codexTask');
    assert.equal(detail.binary,binary);
    assert.equal(detail.cwd,project);
    assert.equal(detail.message,'review');
    return approved;
  };
  const tool = windowsCodex(ask,root,{find:async()=>binary, client:()=>({
    connect:async()=>{},
    request:async (method,params)=>{
      if(method==='thread/start'){
        starts.push(params.sandbox);
        return {thread:{id:'thread'}};
      }
      assert.equal(method,'turn/start');
      assert.equal(params.input[0].text,'review');
      return {turn:{id:'turn'}};
    },
    waitTurn:async()=>({status:'completed',items:[{type:'agentMessage',text:'fixture reply'}]}),
    close:async()=>{closed++;},
  })});
  assert.match((await tool.execute('',{message:'review'})).content[0].text,/USER_DECLINED/);
  assert.deepEqual(starts,[]);
  approved = true;
  for (const edit of [false,true]) {
    const reply = await tool.execute('',{message:'review',edit});
    assert.deepEqual(JSON.parse(reply.content[0].text),{output:'fixture reply',truncated:false});
  }
  assert.deepEqual(starts,['read-only','workspace-write']);
  assert.equal(closed,2);
});

test('Windows Codex returns the final answer over the local app-server protocol',async t=>{
  const {windowsCodex} = await import('../tool/windows-codex.mjs');
  const {CodexClient} = await import('../channels/codex-client.mjs');
  const {spawn} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const server = fileURLToPath(new URL('./fixtures/codex-app-server.mjs',import.meta.url));
  const {base,root} = await fixture(t);
  const binary = join(base,'codex.exe'), project = join(base,'project');
  await writeFile(binary,'fixture only');
  await mkdir(project);
  const ask = async operation=>operation==='codexProject' ? project : operation==='codexTask';
  const tool = windowsCodex(ask,root,{
    find:async()=>binary,
    client:(path,cwd)=>new CodexClient(path,cwd,{spawnProcess:(_exe,args,opts)=>{
      assert.deepEqual(args,['app-server','--listen','stdio://']);
      return spawn(process.execPath,[server],opts);
    }}),
  });
  const result = await tool.execute('',{message:'review'});
  assert.match(result.content[0].text,/PUBLIC_CHILD_RESULT/);
});

test('Windows control actions accept no model targets and distinguish an unconfirmed click', async ()=>{
  let decision = null;
  const tool = windowsLocalTools({windowsAction:async ()=>decision}).find(t=>t.name==='windows_window');
  const run = operation=>tool.execute('call',{operation});
  await assert.rejects(tool.execute('call',{operation:'pressButton',id:'model choice'}),/INVALID_OPERATION/);
  assert.match((await run('readControls')).content[0].text,/USER_DECLINED/);
  decision = ['Approved label',42];
  assert.deepEqual(JSON.parse((await run('readControls')).content[0].text),{labels:['Approved label']});
  decision = false;
  assert.match((await run('pressButton')).content[0].text,/ACTION_UNCONFIRMED/);
  decision = true;
  assert.deepEqual(JSON.parse((await run('pressButton')).content[0].text),{accepted:true});
});

test('scoped Windows commands recheck creation and skip private descendants',async t=>{
  const {root,query,options,calls}=await fixture(t);
  const tool=windowsLocalTools(options).find(tool=>tool.name==='file_create_folder');
  assert.equal(JSON.parse((await tool.execute('',{path:'reports'})).content[0].text).created,true);
  assert.equal(calls.at(-1).detail.path,join(root,'reports'));
  assert.equal((await tool.execute('',{path:'../other'})).isError,true);
  assert.equal((await query('stat','reports')).directory,true);
  assert.deepEqual((await query('tree','.')).entries.map(i=>i.path).sort(),['note.txt','reports']);
  assert.equal((await query('head','note.txt')).lines[1],'你好');
  assert.equal((await query('tail','note.txt')).lines[2],'b');
});

test('background Codex approval, isolation, cancellation and recovery never replay a turn',async t=>{
  const {WindowsJobs}=await import('../tool/windows-jobs.mjs');
  const {windowsCodex}=await import('../tool/windows-codex.mjs');
  const {base,root}=await fixture(t);
  const binary=join(base,'codex.exe'),project=join(base,'project');
  await writeFile(binary,'fixture'); await mkdir(project);
  const jobs=new WindowsJobs(root);
  await jobs.init();
  let calls=0,interrupts=0,release;
  const waiting=new Promise(resolve=>{release=resolve;});
  const tool=windowsCodex(async(op,detail)=>{
    if(op==='codexProject') return project;
    assert.equal(detail.background,true);
    return true;
  },root,{jobs,session:'chat',find:async()=>binary,client:()=>({
    connect:async()=>{},close:async()=>{},
    request:async method=>{
      if(method==='thread/start') return {thread:{id:'thread'}};
      if(method==='turn/interrupt') {interrupts++;return;}
      calls++; return {turn:{id:'turn'}};
    },
    waitTurn:async(_,__,signal)=>{
      if(calls===1) {
        release();
        await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('stop'))));
      }
      return {status:'completed',items:[{type:'agentMessage',text:'reviewed'}]};
    },
  })});
  const submit=async()=>JSON.parse((await tool.execute('',{message:'review',background:true})).content[0].text);
  const first=await submit();
  assert.ok(first.id);
  await waiting;
  assert.deepEqual(jobs.list('other'),[]);
  assert.equal(jobs.stop(first.id,'other'),false);
  assert.equal((await submit()).error,'CODEX_BUSY');
  const interrupted=new WindowsJobs(root);
  await interrupted.init();
  assert.equal(interrupted.list()[0].status,'unknown');
  const done=jobs.active.done;
  assert.equal(jobs.stop(first.id,'chat'),true);
  await done;
  assert.equal(interrupts,1);
  assert.equal(jobs.list()[0].status,'stopped');
  const second=await submit();
  await jobs.active.done;
  assert.equal(jobs.list()[0].output,'reviewed');
  assert.equal(JSON.parse((await jobs.tool('other').execute('',{id:second.id})).content[0].text).error,'NOT_FOUND');
  assert.equal(calls,2);
});
