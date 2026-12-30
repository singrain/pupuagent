import { fetchExternal } from './remote-http.mjs';
import { platform } from 'node:process';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

function guardedSpawn(binary,args) {
  return fork(new URL('./tunnel-guardian.mjs',import.meta.url),[binary,...args],{
    execArgv:[],windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],
  });
}

const originPattern = /^https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com$/;
const nonce = () => randomBytes(24).toString('hex');

// A logged URL and a live edge connection don't prove the public hostname resolves.
// Only a fresh round trip to this particular harness can publish the URL.
export async function probeTunnel(check, signal, request = fetchExternal) {
  try {
    const res = await request(check.url + check.path, {
      redirect:'manual', cache:'no-store', signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),
    });
    void res.body?.cancel().catch(()=>{});
    if (res.status === 204 && res.headers.get('x-pupu-check') === check.answer) return 'ok';
  } catch { /* A local outage should not rotate a working hostname. */ }
  if (signal.aborted) return 'offline';
  try {
    const control = await request('https://trycloudflare.com/', {
      method:'HEAD', redirect:'manual', signal:AbortSignal.any([signal,AbortSignal.timeout(3000)]),
    });
    return control.status < 500 && control.status !== 429 ? 'unreachable' : 'offline';
  } catch { return 'offline'; }
}

export class TemporaryTunnel {
  process = null;
  ready = false;
  retiring = new Set();
  constructor(onURL, {
    binary = fileURLToPath(new URL(platform === 'win32' ? '../../cloudflared.exe' : '../../pupu-runtime/cloudflared', import.meta.url)),
    spawnProcess = guardedSpawn, probe = probeTunnel, heartbeat = 45000, delays = [2000,5000,10000,15000],
    grace = 1500, startup = 85000, allowPreview = () => false,
  } = {}) {
    Object.assign(this,{onURL,binary,spawnProcess,probe,heartbeat,delays,grace,startup,allowPreview});
  }

  respond(req,res) {
    const check=this.check;
    if (!check || req.method!=='GET' || req.url!==check.path || req.headers.host!==new URL(check.url).host) return false;
    res.writeHead(204,{'cache-control':'no-store','x-pupu-check':check.answer});
    res.end();
    return true;
  }

  start(port, {renew=false}={}) {
    if (this.pending && (!renew || (!this.ready && !this.registeredURL))) return this.pending;
    if (renew) this.stop();
    let child;
    try {
      child=this.spawnProcess(this.binary,['tunnel','--config',platform==='win32'?'NUL':'/dev/null','--no-autoupdate','--url',
        'http://127.0.0.1:'+port,'--protocol','http2'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
    } catch {
      this.onURL(null,'TUNNEL_UNAVAILABLE');
      return Promise.reject(Error('TUNNEL_UNAVAILABLE'));
    }
    this.process=child;
    this.unverified=false;
    const controller=new AbortController();
    let buffer='', candidate, timer, failures=0;
    const current=()=>this.process===child && !controller.signal.aborted;
    const force=()=>{ if (child.pid && child.exitCode==null && child.signalCode==null) child.kill('SIGKILL'); };
    if (!child.disconnect) {
      process.once('exit',force);
      child.once('exit',()=>process.off('exit',force));
    }
    this.pending = new Promise((resolve,reject)=>{
      let deadline=setTimeout(()=>fail('TUNNEL_UNAVAILABLE'),this.startup);
      deadline.unref();
      const fail=(reason,exited=false)=>{
        if (!current()) return;
        clearTimeout(deadline);
        clearTimeout(timer);
        controller.abort();
        this.process=this.pending=this.cancel=this.check=this.registeredURL=this.confirmAccess=null;
        this.ready=false;
        reject(Error(reason || 'TUNNEL_UNAVAILABLE'));
        if (!exited) this.terminate(child,force);
        if (exited || !child.pid) process.off('exit',force);
        this.onURL(null,reason);
      };
      this.cancel=()=>fail(null);
      let lastAccess=0;
      const confirm=()=>{
        failures=0;
        this.unverified=false;
        if (!this.ready) {
          clearTimeout(deadline);
          this.ready=true;
          this.onURL(candidate);
          resolve(candidate);
        }
      };
      // A paired client can reach the address even if the host's own DNS cannot.
      this.confirmAccess=origin=>{
        if (!current() || !candidate || origin!==candidate) return;
        lastAccess=Date.now();
        confirm();
      };
      const inspect=async()=>{
        const check=this.check={url:candidate,path:'/.well-known/pupu-check/'+nonce(),answer:nonce()};
        let result;
        try { result=await this.probe(check,controller.signal); }
        catch { result='offline'; }
        if (!current()) return;
        this.check=null;
        let delay=this.heartbeat;
        if (result==='ok' || (lastAccess && Date.now()-lastAccess<120000)) {
          confirm();
        } else if (result==='offline') {
          this.unverified=true;
          failures=0;
          delay=this.ready ? 15000 : 2000;
        } else {
          this.unverified=true;
          // A first lookup can cache a negative answer for a minute while
          // Quick Tunnel publishes its DNS record. Give that cache time to expire.
          const delays=this.ready ? this.delays : [2000,5000,10000,15000,20000,15000];
          if (failures>=delays.length && (this.ready || !this.registeredURL)) return fail('TUNNEL_UNREACHABLE');
          delay=delays[Math.min(failures++,delays.length-1)];
        }
        timer=setTimeout(inspect,delay);
        timer.unref();
      };
      child.stderr.on('data',chunk=>{
        if (!current() || this.registeredURL) return;
        buffer=(buffer+chunk.toString()).slice(-16000);
        if (/status 429\b/.test(buffer)) return fail('TUNNEL_RATE_LIMITED');
        const match=buffer.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com\b/);
        if (!candidate && match && originPattern.test(match[0])) {
          candidate=match[0];
          void inspect();
        }
        // Registration confirms the edge route. DNS on this computer may lag
        // behind other clients, so let the same hostname settle before rotating.
        if (candidate && /Registered tunnel connection\b/.test(buffer)) {
          this.registeredURL=candidate;
          if (!this.ready && this.allowPreview()) {
            clearTimeout(deadline);
            deadline=setTimeout(()=>fail('TUNNEL_UNREACHABLE'),300000);
            deadline.unref();
          }
        }
      });
      child.once('error',()=>fail('TUNNEL_UNAVAILABLE'));
      child.once('exit',()=>fail('TUNNEL_UNAVAILABLE',true));
    });
    return this.pending;
  }

  terminate(child,force) {
    // killed only indicates that a signal was sent. Wait for actual exit before
    // dropping the forced-shutdown fallback, including during address changes.
    if (!child.pid) { child.kill(); return; }
    const done=new Promise(resolve=>{
      const timer=setTimeout(()=>{
        if (!child.disconnect) force();
        resolve();
      },child.disconnect ? 3000 : this.grace);
      child.once('exit',()=>{ clearTimeout(timer); resolve(); });
      if (child.disconnect) {
        if (child.connected) child.disconnect();
      } else child.kill();
    });
    this.retiring.add(done);
    void done.then(()=>this.retiring.delete(done));
  }

  stop() {
    this.cancel?.();
    return Promise.all(this.retiring);
  }
}
