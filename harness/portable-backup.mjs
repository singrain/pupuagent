// Portable snapshots never install credentials, active jobs or extension trust.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { DatabaseSync, backup } from 'node:sqlite';

const limit = 64 * 1024 * 1024;
const magic = Buffer.from('PUPU01');
const fixed = ['character.json','session-history.json','active-session.json','memory.json','memory.sqlite',
  'spaces.json','shared-boards.json','tasks.json','tasks-archive.json','migration/mcp.json'];
const inside = (root, path) => {
  const part = relative(root,path);
  return part && !part.startsWith('..') && resolve(root,part)===path && !part.includes(':');
};
function check(value) { if (!value) throw Error('INVALID_PORTABLE_BACKUP'); }
function validate(name) {
  check(typeof name==='string' && name.split('/').every(p=>p && !/[. ]$|[\\:*?"<>|\x00-\x1f]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)));
  check(fixed.includes(name) || /^(sessions|attachments|migration\/skills|workspace\/imported-\d+)\//.test(name)
    || /^space-[\w-]+\.json$/.test(name));
}
async function read(path,max) {
  const stat=await lstat(path);
  check(stat.isFile() && stat.size<=max && stat.nlink===1);
  return readFile(path);
}
async function keyAt(file,root) {
  const path=await realpath(file);
  check(!inside(root,path));
  const key=await read(path,32);
  check(key.length===32);
  return key;
}
async function exclusive(file,data) {
  const handle=await open(file,'wx',0o600);
  try { await handle.writeFile(data); await handle.sync(); }
  catch (error) { await handle.close(); await unlink(file); throw error; }
  finally { await handle.close(); }
}
export async function createBackup(source,file,keyFile,include=[]) {
  const root=await realpath(source), key=await keyAt(keyFile,root);
  const keyPath=await realpath(keyFile);
  const files=[], skipped=[];
  let left=limit;
  function add(name,bytes) {
    validate(name);
    left-=bytes.length;
    check(left>=0 && files.length<10000);
    files.push([name,bytes.toString('base64')]);
  }
  async function copy(path,name) {
    const stat=await lstat(path);
    if (stat.isDirectory()) {
      for (const child of await readdir(path)) await copy(join(path,child),name+'/'+child);
    } else add(name,await read(path,left));
  }
  const names=new Set(await readdir(root));
  check(names.has('sessions') || names.has('memory.sqlite') || names.has('tasks.json') || names.has('character.json'));
  for (const name of ['sessions','attachments','skills',...fixed,'mcp-servers.json']) {
    if (!names.has(name)) continue;
    const path=join(root,name);
    if (name==='active-session.json') {
      const session=JSON.parse(await read(path,limit));
      const active=session?.path && await realpath(session.path).catch(()=>null);
      if (active && inside(join(root,'sessions'),active)) {
        const local=relative(root,active).split(sep).join('/');
        validate(local);
        add(name,Buffer.from(JSON.stringify({path:local})));
      }
    } else if (name==='session-history.json') {
      const history=JSON.parse(await read(path,limit));
      for (const project of Object.values(history.projects||{})) project.root='';
      add(name,Buffer.from(JSON.stringify(history)));
    } else if (name==='memory.sqlite') {
      const stat=await lstat(path);
      check(stat.isFile() && stat.nlink===1 && stat.size<=left);
      const db=new DatabaseSync(path,{readOnly:true});
      const temp=await mkdtemp(join(tmpdir(),'pupu-memory-'));
      try {
        const dest=join(temp,name);
        await backup(db,dest);
        add(name,await read(dest,left));
      } finally { db.close(); await rm(temp,{recursive:true,force:true}); }
    } else if (name==='skills') await copy(path,'migration/skills');
    else if (name==='spaces.json') {
      const items=[];
      for (const item of JSON.parse(await read(path,limit)).items) {
        const dir=await realpath(item.path).catch(()=>null);
        if (!dir || (!inside(join(root,'workspace'),dir) && !include.includes(dir)) || inside(dir,root) || dir===root || inside(dir,keyPath) || !/^[\w-]+$/.test(item.id)) {
          skipped.push(item.title); continue;
        }
        const dest='workspace/imported-'+items.length;
        await copy(dir,dest);
        items.push({...item,path:dest});
        const storage='space-'+item.id+'.json';
        if (names.has(storage)) await copy(join(root,storage),storage);
      }
      add(name,Buffer.from(JSON.stringify({version:1,items})));
    } else if (name==='shared-boards.json') {
      const boards=JSON.parse(await read(path,limit)).boards.map(
        ({id,title,name,peer,side,mine,other,history})=>({id,title,name,peer,side,mine,other,history,
          state:'archived',agent:false,agentSet:true,drafts:[]}));
      add(name,Buffer.from(JSON.stringify({enabled:false,internet:false,boards})));
    } else if (name==='mcp-servers.json') {
      const servers=JSON.parse(await read(path,limit)).servers.map(({id,name,command,url})=>{
        let origin;
        try { origin=new URL(url).origin; } catch {}
        return {id,name,command,origin};
      });
      add('migration/mcp.json',Buffer.from(JSON.stringify(servers)));
    } else if (name.startsWith('tasks')) {
      const {tasks}=JSON.parse(await read(path,limit));
      const safe=tasks.map(({id,title,kind,text,prompt,dueAt,repeatMinutes,runs,history,createdAt})=>
        ({id,title,kind,text,prompt,dueAt,repeatMinutes,runs,history,createdAt,status:'cancelled'}));
      add(name,Buffer.from(JSON.stringify({tasks:safe,events:[]})));
    } else await copy(path,name);
  }
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
  const encrypted=cipher.update(JSON.stringify({files,skipped}));
  const data=Buffer.concat([magic,iv,encrypted,cipher.final(),cipher.getAuthTag()]);
  check(data.length<=limit*2);
  const temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
  await exclusive(temp,data);
  try { await link(temp,file); } finally { await unlink(temp); }
  return {count:files.length,skipped};
}
export async function restoreBackup(file,target,keyFile) {
  const root=resolve(target), data=await read(file,limit*2);
  check(data.subarray(0,6).equals(magic));
  const decipher=createDecipheriv('aes-256-gcm',await keyAt(keyFile,root),data.subarray(6,18));
  decipher.setAuthTag(data.subarray(-16));
  const {files,skipped}=JSON.parse(Buffer.concat([decipher.update(data.subarray(18,-16)),decipher.final()]));
  await mkdir(root,{mode:0o700});
  try {
    for (const [name,encoded] of files) {
      validate(name);
      const path=join(root,name);
      let bytes=Buffer.from(encoded,'base64');
      if (name==='active-session.json') {
        const active=JSON.parse(bytes);
        validate(active.path);
        check(active.path.startsWith('sessions/'));
        bytes=Buffer.from(JSON.stringify({path:join(root,active.path)}));
      }
      if (name==='spaces.json') {
        const registry=JSON.parse(bytes);
        for (const item of registry.items) {
          check(/^workspace\/imported-\d+$/.test(item.path));
          item.path=join(root,item.path);
        }
        bytes=Buffer.from(JSON.stringify(registry));
      }
      await mkdir(dirname(path),{recursive:true,mode:0o700});
      await writeFile(path,bytes,{flag:'wx',mode:0o600});
    }
    return {count:files.length,skipped};
  } catch (error) { await rm(root,{recursive:true,force:true}); throw error; }
}
export async function desktopBackup(source,{folder,vault,restore=false,include=[]}) {
  const [root,dir,keys]=await Promise.all([source,folder,vault].map(path=>realpath(path)));
  check(dir!==keys && !inside(dir,keys) && !inside(keys,dir));
  for (const path of [dir,keys]) check(path!==root && !inside(root,path));
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  if (restore) {
    const target=join(dir,'Pupu-restored-'+stamp);
    const result=await restoreBackup(join(dir,'data.pupubak'),target,join(keys,'recovery.key'));
    return {...result,target};
  }
  check(Array.isArray(include) && include.length<=128);
  const external=await Promise.all(include.map(path=>realpath(path)));
  for(const space of external) {
    check(space!==dir && space!==keys && !inside(space,dir) && !inside(space,keys));
    check(!inside(root,space) || inside(join(root,'workspace'),space));
  }
  const target=join(dir,'Pupu-'+stamp);
  const keyDir=join(keys,'Pupu-key-'+stamp);
  await mkdir(target,{mode:0o700});
  await mkdir(keyDir,{mode:0o700});
  const key=join(keyDir,'recovery.key');
  await exclusive(key,randomBytes(32));
  const result=await createBackup(root,join(target,'data.pupubak'),key,external);
  return {...result,target,keyDir};
}

export async function dailyBackup(root,dir,key,day=new Date().toISOString().slice(0,10)) {
  check(/^\d{4}-\d\d-\d\d$/.test(day));
  await mkdir(dir,{recursive:true,mode:0o700});
  check(!inside(await realpath(root),await realpath(dir)) && await realpath(root)!==await realpath(dir));
  // A shared backup disk may also hold snapshots from another profile or key generation.
  const profile=createHmac('sha256',await keyAt(key,await realpath(root))).update(await realpath(root)).digest('hex').slice(0,20);
  const prefix='pupu-'+profile+'-';
  const name=prefix+day+'.pupubak';
  const prior=(await readdir(dir)).filter(n=>n.startsWith(prefix) && /^\d{4}-\d\d-\d\d\.pupubak$/.test(n.slice(prefix.length))).sort();
  if (prior.includes(name)) return;
  const result=await createBackup(root,join(dir,name),key);
  for (const old of prior.slice(0,-6)) await unlink(join(dir,old));
  return result;
}
// JSON serialization and encryption of large archives must not stall chat or stop requests.
let active=false;
export async function backupWorker(action,...args) {
  check(!active);
  active=true;
  try {
    return await new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{workerData:{action,args}});
      worker.once('message',resolve);
      worker.once('error',reject);
      worker.once('exit',()=>reject(Error('BACKUP_INTERRUPTED')));
    });
  } finally { active=false; }
}

export function scheduleBackups(root,env=process.env) {
  const {PUPU_BACKUP_DIR:dir,PUPU_BACKUP_KEY_FILE:key}=env;
  if (!dir || !key) return;
  const run=async()=>{
    if (active) return;
    try { await backupWorker('daily',root,dir,key); }
    catch { console.error('PUPU_BACKUP_FAILED'); }
  };
  setTimeout(run,60000).unref();
  setInterval(run,3600000).unref();
}
if (!isMainThread && workerData?.action==='desktop') {
  parentPort.postMessage(await desktopBackup(...workerData.args));
} else if (!isMainThread && workerData?.action==='daily') {
  parentPort.postMessage(await dailyBackup(...workerData.args));
} else if (isMainThread && process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [action,a,b,key,...include]=process.argv.slice(2);
  if (action==='key') await exclusive(a,randomBytes(32));
  else if (action==='backup') console.log(await createBackup(a,b,key,await Promise.all(include.map(path=>realpath(path)))));
  else if (action==='restore') console.log(await restoreBackup(a,b,key));
  else throw Error('key KEY | backup DATA FILE KEY | restore FILE NEW_DATA KEY');
}
