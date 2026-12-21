import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { activate, seal } from '../../scripts/windows-release.mjs';

test('Windows install and rollback never activate incomplete or modified bundles',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'Release 测试 '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'install'), source=join(dir,'app');
  const launcher=()=>readFile(join(root,'Pupu.cmd'),'utf8');
  for(const name of ['pupu.exe','flutter_windows.dll','data/app.so','data/icudtl.dat',
    'runtime/node.exe','runtime/harness/server.mjs','runtime/cloudflared.exe','windows-release.mjs']){
    const path=join(source,name);
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,name);
  }
  await seal(source,'1.0.0+1');
  const first=await activate(root,source);
  await assert.rejects(activate(root,null),/No previous/);
  await writeFile(join(source,'pupu.exe'),'new');
  await assert.rejects(activate(root,source),/verification/);
  assert.ok((await launcher()).includes(first.id));
  await seal(source,'1.0.1+2');
  const second=await activate(root,source);
  assert.notEqual(first.id,second.id);
  assert.deepEqual(await activate(root,null),first);
  await writeFile(join(root,'versions',second.id,'pupu.exe'),'bad');
  await assert.rejects(activate(root,null),/verification/);
  assert.ok((await launcher()).startsWith('@rem pupu '+first.id));
});
