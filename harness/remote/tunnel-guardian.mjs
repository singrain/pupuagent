import { spawn } from 'node:child_process';

// The IPC pipe closes even when the harness crashes. Only this process holds
// the child handle, so a different profile or a reused PID cannot be signalled.
if (!process.connected) process.exit(1);
const [binary,...args]=process.argv.slice(2);
const child=spawn(binary,args,{windowsHide:true,stdio:['ignore','ignore','inherit']});
let stopping=false;
function stop() {
  if (stopping || child.exitCode!=null || child.signalCode!=null) return;
  stopping=true;
  child.kill();
  setTimeout(()=>{
    if (child.exitCode==null && child.signalCode==null) child.kill('SIGKILL');
  },1500).unref();
}
process.once('disconnect',stop);
process.on('SIGTERM',stop);
process.on('SIGINT',stop);
child.once('error',()=>{ if(!child.pid) process.exit(1); });
child.once('exit',code=>process.exit(code ?? 1));
