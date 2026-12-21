import { platform } from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export class TemporaryTunnel {
  constructor(onURL, { binary = fileURLToPath(new URL(platform === 'win32' ? '../../cloudflared.exe' : '../../pupu-runtime/cloudflared', import.meta.url)), spawnProcess = spawn } = {}) { Object.assign(this, { onURL, binary, spawnProcess }); }
  start(port, { renew = false } = {}) {
    // Share in-flight starts, but an explicit renewal must replace a live tunnel.
    if (this.pending && (!renew || !this.ready)) return this.pending;
    if (renew) this.stop();
    const process = this.spawnProcess(this.binary, ['tunnel', '--config', platform === 'win32' ? 'NUL' : '/dev/null', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`, '--protocol', 'http2'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    this.process = process;
    this.pending = new Promise((resolve, reject) => {
      let buffer = '', settled = false;
      const fail = (reason = 'TUNNEL_UNAVAILABLE') => {
        clearTimeout(timer);
        if (!settled) { settled = true; reject(new Error(reason)); }
        if (this.process === process) { this.process = null; this.pending = null; this.ready = false; this.cancel = null; this.onURL(null); }
      };
      this.cancel = fail;
      const timer = setTimeout(() => { fail(); process.kill(); }, 45000); timer.unref();
      process.stderr.on('data', chunk => {
        buffer = (buffer + chunk.toString()).slice(-16000);
        // Cloudflare rate-limits unauthenticated quick tunnels with 429. Say so separately,
        // or the UI only shows failed.
        if (!settled && /status 429\b/.test(buffer)) { fail('TUNNEL_RATE_LIMITED'); process.kill(); return; }
        const match = buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/);
        if (match && !settled && this.process === process) { settled = true; this.ready = true; clearTimeout(timer); this.onURL(match[0]); resolve(match[0]); }
      });
      process.once('error', () => fail()); process.once('exit', () => fail());
    });
    return this.pending;
  }
  stop() {
    const process = this.process;
    this.cancel?.();
    this.process = null; this.pending = null; this.ready = false; this.cancel = null;
    process?.kill(); this.onURL(null);
  }
}
