import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export class TemporaryTunnel {
  constructor(onURL, { binary = fileURLToPath(new URL('../pupu-runtime/cloudflared', import.meta.url)), spawnProcess = spawn } = {}) { Object.assign(this, { onURL, binary, spawnProcess }); }
  start(port) {
    if (this.pending) return this.pending;
    this.pending = new Promise((resolve, reject) => {
      const process = this.spawnProcess(this.binary, ['tunnel', '--config', '/dev/null', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`, '--protocol', 'http2'], { stdio: ['ignore', 'ignore', 'pipe'] });
      this.process = process; let buffer = '', settled = false;
      const fail = () => { clearTimeout(timer); if (!settled) { settled = true; reject(new Error('TUNNEL_UNAVAILABLE')); } if (this.process === process) { this.process = null; this.pending = null; this.onURL(null); } };
      const timer = setTimeout(() => { process.kill(); fail(); }, 45000); timer.unref();
      process.stderr.on('data', chunk => {
        buffer = (buffer + chunk.toString()).slice(-16000);
        const match = buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/);
        if (match && !settled && this.process === process) { settled = true; clearTimeout(timer); this.onURL(match[0]); resolve(match[0]); }
      });
      process.once('error', fail); process.once('exit', fail);
    });
    return this.pending;
  }
  stop() { const process = this.process; this.process = null; this.pending = null; process?.kill(); this.onURL(null); }
}
