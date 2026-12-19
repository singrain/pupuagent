import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rename, rm, writeFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const unpack = fileURLToPath(new URL('./linux-unpack.py', import.meta.url));
const run = promisify(execFile);

export function packageRequest(command) {
  const npm = /^npm install ((?:@[a-z0-9][a-z0-9.-]*\/)?[a-z0-9][a-z0-9_.-]*)@(\d+\.\d+\.\d+)$/.exec(command);
  const pip = /^pip install ([a-zA-Z0-9][a-zA-Z0-9_.-]*)==(\d+(?:\.\d+){1,3})$/.exec(command);
  if (!npm && !pip) throw Error('需要固定版本，例如 npm install lodash@4.17.21 或 pip install six==1.17.0');
  const [,name,version] = npm || pip;
  return { name, version, kind:npm ? 'npm' : 'pip' };
}

async function download(url, host, limit, signal, fetcher) {
  const target = new URL(url);
  if (target.origin !== 'https://' + host || target.username || target.password) throw Error('PACKAGE_SOURCE');
  const response = await fetcher(target, { signal, redirect:'error' });
  if (!response.ok) throw Error('PACKAGE_HTTP_' + response.status);
  const buffers = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > limit) throw Error('PACKAGE_SIZE');
    buffers.push(chunk);
  }
  return Buffer.concat(buffers);
}

// Fetch only a pinned registry artifact. Never run npm, pip, build backends or project hooks.
export async function installPackage(files, cwd, spec, signal, fetcher = fetch) {
  const {name, version, kind} = spec;
  const npm = kind === 'npm';
  const registry = npm ? 'registry.npmjs.org' : 'pypi.org';
  const route = npm ? '/' + encodeURIComponent(name) + '/' + version : '/pypi/' + name + '/' + version + '/json';
  const meta = JSON.parse(await download('https://' + registry + route, registry, 2097152, signal, fetcher));
  const item = npm ? meta.dist : meta.urls.find(row => /-(?:py2\.)?py3-none-any\.whl$/.test(row.filename));
  if (!item) throw Error('仅支持纯 Python wheel 和 npm 发布包。');
  const bytes = await download(npm ? item.tarball : item.url, npm ? registry : 'files.pythonhosted.org',
    16777216, signal, fetcher);
  const actual = npm ? 'sha512-' + createHash('sha512').update(bytes).digest('base64')
    : createHash('sha256').update(bytes).digest('hex');
  if (actual !== (npm ? item.integrity : item.digests.sha256)) throw Error('PACKAGE_DIGEST');
  const folder = join(cwd, npm ? 'node_modules' : '.pupu-python');
  const target = join(folder, npm ? name : name.toLowerCase().replace(/[-_.]+/g,'-'));
  const parent = await files.guard(join(target,'..'), true);
  await mkdir(parent,{recursive:true, mode:0o700});
  await files.guard(target, true);
  const staging = await mkdtemp(join(parent,'.install-'));
  try {
    await writeFile(join(staging,'archive'),bytes,{mode:0o600});
    await run('/usr/bin/prlimit',['--as=268435456','--cpu=10','--fsize=16777216','--','/usr/bin/python3','-IS',unpack,kind],{cwd:staging,env:{LANG:'C.UTF-8'},signal,timeout:15000});
    await files.guard(target,true);
    const existing = await lstat(target).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (existing) throw Error('依赖目录已存在，未覆盖。');
    signal.throwIfAborted();
    await rename(join(staging,'package'),target);
    return {exitCode:0,stdout:target,stderr:'仅安装指定包，不自动安装传递依赖。'};
  } finally { await rm(staging,{recursive:true,force:true}); }
}
