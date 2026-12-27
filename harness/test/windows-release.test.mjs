import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { activate, seal, verify } from '../../scripts/windows-release.mjs';

test('Windows install and rollback never activate incomplete or modified bundles',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'Release 测试 '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'install'), source=join(dir,'app');
  const launcher=()=>readFile(join(root,'Pupu.cmd'),'utf8');
  for(const name of ['install.cmd','rollback.cmd','msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll',
    'data/flutter_assets/assets/design/pupu-states/idle.png','pupu.exe','flutter_windows.dll','data/app.so','data/icudtl.dat',
    'runtime/node.exe','runtime/harness/server.mjs','runtime/cloudflared.exe','windows-release.mjs']){
    const path=join(source,name);
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,name);
  }
  await assert.rejects(seal(source,'1.0.0+1'),/Missing .*happy.png/);
  for (const path of ['happy.png','sleep.png','working.png']) {
    await writeFile(join(source,'data/flutter_assets/assets/design/pupu-states',path),'image');
  }
  for (const path of ['tool/windows-local.mjs','tool/windows-codex.mjs','tool/windows-workspace.mjs',
    'remote/remote-web/app.js','remote/remote-web/markdown.js','remote/remote-web/boards.js',
    'remote/remote-web/boards.html','remote/remote-web/boards.css','remote/remote-web/boards-theme.js',
    'remote/remote-web/localization.json','remote/remote-web/hub.html']) {
    const target = join(source,'runtime/harness',path);
    await mkdir(dirname(target),{recursive:true});
    await writeFile(target,'fixture');
  }
  await rm(join(source,'vcruntime140.dll'));
  await assert.rejects(seal(source,'1.0.0+1'), /Missing vcruntime140.dll/);
  await writeFile(join(source,'vcruntime140.dll'),'runtime');
  await seal(source,'1.0.0+1');
  // A pre-format install must still be a usable rollback target.
  const manifest = join(source,'bundle.json');
  const legacy = JSON.parse(await readFile(manifest,'utf8'));
  delete legacy.format;
  const missing = 'data/flutter_assets/assets/design/pupu-states/happy.png';
  delete legacy.files[missing];
  await rm(join(source,missing));
  await writeFile(manifest,JSON.stringify(legacy));
  const first=await activate(root,source);
  await writeFile(join(source,missing),'image');
  assert.ok((await launcher()).includes('versions\\'+first.id));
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

// The Windows SDK and macOS ship bsdtar. GNU tar does not create ZIP archives.
test('Windows ZIP carries the tracked backend through extraction, update and rollback', {
  skip: !['win32','darwin'].includes(process.platform),
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'Pupu 打包 '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const repo = fileURLToPath(new URL('../../',import.meta.url));
  const source = join(dir,'Release'), extracted = join(dir,'Extracted app');
  const archive = join(dir,'Pupu-Windows-x64.zip');
  const install = join(dir,'Programs','Pupu');
  const backend = 'runtime/harness';
  const run = (exe,args,cwd=repo) => execFileSync(exe,args,{
    cwd, env:{...process.env,COPYFILE_DISABLE:'1'},
  });
  run(process.execPath,['scripts/stage-windows.mjs',join(source,backend)]);
  for (const name of ['happy','working','sleep','idle']) {
    const asset = 'assets/design/pupu-states/'+name+'.png';
    const destination = join(source,'data/flutter_assets',asset);
    await mkdir(dirname(destination),{recursive:true});
    await copyFile(join(repo,asset),destination);
  }
  await copyFile(join(repo,'scripts/windows-release.mjs'),join(source,'windows-release.mjs'));
  // The Windows workflow repeats this check using real binaries.
  for (const path of ['install.cmd','rollback.cmd','MSVCP140.dll','vcruntime140.dll',
    'vcruntime140_1.dll','pupu.exe','flutter_windows.dll','data/app.so','data/icudtl.dat',
    'runtime/node.exe','runtime/cloudflared.exe']) {
    await writeFile(join(source,path),'fixture');
  }
  const tar = process.platform === 'win32' ? 'tar.exe' : 'tar';
  run(process.execPath,[join(source,'windows-release.mjs'),'seal','1.0.0+1']);
  // Windows tar can lose Unicode arguments. Keep the Chinese path in the native working directory.
  run(tar,['-a','-cf',basename(archive),'-C',basename(source),'.'],dir);
  assert.equal((await readFile(archive)).subarray(0,2).toString(),'PK');
  await mkdir(extracted);
  run(tar,['-xf',basename(archive),'-C',basename(extracted)],dir);
  assert.equal(await verify(extracted),'1.0.0+1');
  run(process.execPath,[join(extracted,'windows-release.mjs'),'verify','1.0.0+1']);
  const first = await activate(install,extracted);
  assert.match(await readFile(join(install,'Pupu.cmd'),'utf8'),/pupu\.exe" --tray/);
  const deployed = join(install,'versions',first.id,backend);
  for (const name of ['server.mjs','tool/windows-local.mjs','tool/windows-workspace.mjs','tool/windows-codex.mjs','remote/remote-web/hub.html']) {
    assert.deepEqual(await readFile(join(deployed,name)),await readFile(join(repo,'harness',name)));
  }
  await assert.rejects(readFile(join(deployed,'test/windows-host.test.mjs')), {code:'ENOENT'});
  await writeFile(join(extracted,'pupu.exe'),'second');
  await seal(extracted,'1.0.1+2');
  const second = await activate(install,extracted);
  assert.equal(second.version,'1.0.1+2');
  assert.deepEqual(await activate(install,null),first);
  assert.equal(await readFile(join(install,'versions',first.id,'pupu.exe'),'utf8'),'fixture');
});
