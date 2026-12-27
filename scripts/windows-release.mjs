import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const required = ['install.cmd','rollback.cmd','msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll',
  'data/flutter_assets/assets/design/pupu-states/idle.png','pupu.exe','flutter_windows.dll','data/app.so','data/icudtl.dat',
  'runtime/node.exe','runtime/harness/server.mjs','runtime/cloudflared.exe','windows-release.mjs'];
const manifest = 'bundle.json';
const versionPattern = /^\d+\.\d+\.\d+\+\d+$/;
const desktopFiles = [
  ...['happy','working','sleep'].map(name=>'data/flutter_assets/assets/design/pupu-states/'+name+'.png'),
  ...['tool/windows-local.mjs','tool/windows-workspace.mjs','tool/windows-codex.mjs',
    'remote/remote-web/app.js','remote/remote-web/localization.json','remote/remote-web/hub.html']
    .map(name=>'runtime/harness/'+name),
];

async function inventory(root, desktop = false) {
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
  if (names.size !== Object.keys(files).length) throw Error('Duplicate Windows filename');
  for (const name of desktop ? [...required,...desktopFiles] : required) if (!names.has(name)) throw Error('Missing ' + name);
  return files;
}

export async function seal(root, version) {
  if (!versionPattern.test(version)) throw Error('Invalid version');
  const files = await inventory(root,true);
  // Older format-2 bundles predate the shared renderer and must remain valid rollback targets.
  for (const asset of ['markdown.js','boards.js','boards.html','boards.css','boards-theme.js']) {
    const name = 'runtime/harness/remote/remote-web/' + asset;
    if (!files[name]) throw Error('Missing ' + name);
  }
  await writeFile(join(root,manifest),JSON.stringify({format:2,version,files}));
}

export async function verify(root) {
  const expected = JSON.parse(await readFile(join(root,manifest),'utf8'));
  // Pre-format bundles remain valid rollback targets.
  if (!versionPattern.test(expected.version) || (expected.format !== undefined && expected.format !== 2))
    throw Error('Invalid release manifest');
  const actual = await inventory(root,expected.format === 2);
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
    'if /i "%~1"=="--tray" (start "" ".\\pupu.exe" --tray) else (start "" ".\\pupu.exe")',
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
  else if (action === 'verify') {
    const verified = await verify(bundle);
    if (version && verified !== version) throw Error('Unexpected release version');
    console.log('Verified Windows bundle ' + verified);
  } else {
    if (process.platform !== 'win32' || !['install','rollback'].includes(action)) throw Error('Invalid action');
    const root = join(process.env.LOCALAPPDATA,'Programs','Pupu');
    const result = await activate(root,action === 'install' ? bundle : null);
    console.log('Pupu ' + result.version + ' ready: ' + join(root,'Pupu.cmd'));
  }
}
