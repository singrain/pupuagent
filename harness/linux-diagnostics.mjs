import { constants, lstat, open, opendir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import pkg from './package.json' with {type:'json'};

// Scan on demand only. Large workspaces must not monopolize the service.
async function usage(root) {
  const result = {data:0,workspace:0,logs:0,partial:false};
  const dirs = [[root,'data']];
  const until = performance.now() + 2000;
  let remaining = 20000;
  while (dirs.length) {
    const [path,section] = dirs.pop();
    try {
      if (!(await lstat(path)).isDirectory()) { result.partial = true; continue; }
      for await (const entry of await opendir(path)) {
        if (--remaining < 0 || performance.now() > until) return {...result,partial:true};
        const target = join(path,entry.name);
        const bucket = path !== root ? section : entry.name === 'logs' ? 'logs'
          : ['workspace','projects'].includes(entry.name) ? 'workspace' : 'data';
        if (entry.isDirectory()) dirs.push([target,bucket]);
        else if (entry.isFile()) result[bucket] += (await lstat(target)).size;
      }
    } catch { result.partial = true; }
  }
  return result;
}

// Neither provider messages nor arbitrary error codes are safe for a browser.
async function recentErrors(root) {
  const events = [];
  const dir = join(root,'logs');
  if (!(await lstat(dir).catch(()=>null))?.isDirectory()) return events;
  for (let day=0; day<7 && events.length<12; day++) {
    const date = new Date();
    date.setDate(date.getDate()-day);
    const stamp = [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
    let file;
    try {
      file = await open(join(dir,'harness-'+stamp+'.log'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1) continue;
      const bytes = Buffer.alloc(Math.min(info.size,65536));
      const {bytesRead} = await file.read(bytes,0,bytes.length,info.size-bytes.length);
      for (const line of bytes.toString('utf8',0,bytesRead).split('\n').reverse()) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        if (!['setup','chat','think','scheduler','dream','model'].includes(row?.phase) ||
            !Number.isFinite(Date.parse(row.at))) continue;
        const status = Number.isInteger(row.status) && row.status>=400 && row.status<=599 ? row.status : null;
        events.push({at:new Date(row.at).toISOString(),phase:row.phase,status});
        if (events.length===12) break;
      }
    } catch { /* The service may have no logs for this date. */ }
    finally { await file?.close(); }
  }
  return events;
}

export function createDiagnostics(root,timeZone) {
  let scan;
  return async ({busy,tasks,channels}) => {
    scan ??= Promise.all([usage(root),statfs(root),recentErrors(root)]).finally(()=>{scan=null;});
    const [storage,disk,errors] = await scan;
    return { version:pkg.version, node:process.version, arch:process.arch, timeZone,
      uptime:Math.floor(process.uptime()), rss:process.memoryUsage.rss(), busy,
      free:disk.bavail*disk.bsize, storage, errors,
      pending:tasks.filter(t=>t.status==='pending').length,
      channels:channels.map(({id,status})=>({id,status})) };
  };
}
