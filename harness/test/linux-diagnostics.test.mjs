import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDiagnostics} from '../linux-diagnostics.mjs';

test('Linux diagnostics restrict error fields and skip linked directories',async t=>{
  const root=await mkdtemp(join(tmpdir(),'pupu-status-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'logs');
  await mkdir(dir);
  await mkdir(join(root,'workspace'));
  await writeFile(join(root,'workspace','note'),'test');
  await symlink(root,join(root,'workspace','loop'));
  const now=new Date();
  const day=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
  const entry={phase:'chat',status:503,at:now.toISOString(),message:'secret',code:'secret',endpoint:'secret',model:'secret'};
  await writeFile(join(dir,'harness-'+day+'.log'),JSON.stringify(entry)+'\ninvalid\n'+JSON.stringify({...entry,phase:'secret'}));
  const state=await createDiagnostics(root,'Asia/Shanghai')({busy:false,tasks:[],channels:[{id:'weixin',status:'online',owner:'secret'}]});
  assert.equal(state.storage.workspace,4);
  assert.ok(!state.storage.partial);
  assert.deepEqual(state.errors,[{phase:'chat',status:503,at:entry.at}]);
  assert.ok(!JSON.stringify(state).includes('secret'));
});
