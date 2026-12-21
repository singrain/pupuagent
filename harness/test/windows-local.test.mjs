import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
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
