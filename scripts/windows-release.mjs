import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const required = ['install.cmd','rollback.cmd','msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll',
  'data/flutter_assets/assets/design/pupu-states/idle.png','pupu.exe','flutter_windows.dll','data/app.so','data/icudtl.dat',
  'runtime/node.exe','runtime/harness/server.mjs','runtime/cloudflared.exe','windows-release.mjs'];
const manifest = 'bundle.json';

async function inventory(root) {
  const files = Object.create(null);
  async function walk(dir) {
    const entries = await readdir(join(root, dir), {withFileTypes:true});
    entries.sort((a,b) => (a.name > b.name) - (a.name < b.name));
    for (const item of entries) {
      const name = dir ? dir + '/' + item.name : item.name;
      if (item.isDirectory()) await walk(name);
      else {
        if (!item.isFile()) throw Error('Unexpected link or special file: ' + name);
        if (name === manifest) continue;
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(join(root,name))) hash.update(chunk);
        files[name] = hash.digest('hex');
      }
    }
  }
  await walk('');
  const names = new Set(Object.keys(files).map(name=>name.toLowerCase()));
  for (const name of required) if (!names.has(name)) throw Error('Missing ' + name);
  return files;
}

export async function seal(root, version) {
  if (!/^\d+\.\d+\.\d+\+\d+$/.test(version)) throw Error('Invalid version');
  await writeFile(join(root,manifest),JSON.stringify({version,files:await inventory(root)}));
}

async function verify(root) {
  const expected = JSON.parse(await readFile(join(root,manifest),'utf8'));
  const actual = await inventory(root);
  if (Object.keys(actual).length !== Object.keys(expected.files).length ||
      Object.entries(actual).some(([path, digest]) => expected.files[path] !== digest)) throw Error('Bundle verification failed');
  return expected.version;
}

// Both launch and rollback read the same atomically replaced pointer. A failed
// copy or interrupted update can leave an unused directory but never a mixed app.
export async function activate(root, source) {
  const releases = join(root,'versions');
  await mkdir(releases,{recursive:true});
  const launcher = join(root,'Pupu.cmd');
  let current, previous;
  try {
    const contents = await readFile(launcher,'utf8');
    const ids = /^@rem pupu ([a-f0-9-]{36}) ([a-f0-9-]{36}|none)\r?$/m.exec(contents);
    if (!ids) throw Error('Unexpected launcher');
    [,current,previous] = ids;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!source && (!previous || previous === 'none')) throw Error('No previous installation');
  const id = source ? randomUUID() : previous;
  const target = join(releases,id);
  if (source) {
    await verify(source);
    await cp(source,target,{recursive:true,force:false,errorOnExist:true});
  }
  const version = await verify(target);
  const temp = join(root,randomUUID()+'.tmp');
  const lines = [
    '@rem pupu ' + id + ' ' + (current || 'none'),
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'cd /d "%~dp0versions\\' + id + '" || exit /b 1',
    'start "" ".\\pupu.exe"',
  ];
  await writeFile(temp,lines.join('\r\n')+'\r\n',{flag:'wx'});
  await rename(temp,launcher);
  return {version,id};
}

const self = fileURLToPath(import.meta.url);
if (import.meta.main) {
  const [action,version] = process.argv.slice(2);
  const bundle = dirname(self);
  if (action === 'seal') await seal(bundle,version);
  else {
    if (process.platform !== 'win32' || !['install','rollback'].includes(action)) throw Error('Invalid action');
    const root = join(process.env.LOCALAPPDATA,'Programs','Pupu');
    const result = await activate(root,action === 'install' ? bundle : null);
    console.log('Pupu ' + result.version + ' ready: ' + join(root,'Pupu.cmd'));
  }
}
