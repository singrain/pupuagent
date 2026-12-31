import { absoluteHostPath } from '../store/host-path.mjs';
import { inboundAttachments, MAX_SEND_BODY } from '../store/inbound-attachments.mjs';
import { resolveLocale, withLocale, tr } from '../localization.mjs';
import { Boards } from './boards.mjs';
import { path as boardPath, maxBody } from './board-link.mjs';
import { TemporaryTunnel } from './remote-tunnel.mjs';
import { fetchExternal } from './remote-http.mjs';
import { createServer } from 'node:http';
import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';

const storageVersion = (keys, pairs) => {
  const values = new Map(pairs);
  return createHash('sha256').update(JSON.stringify(keys.map(k=>[k,values.get(k)]))).digest('hex');
};
const hash = value => createHash('sha256').update(value).digest();
const equal = (a, b) => a.length === b.length && timingSafeEqual(a, b);
const deviceValid = (device, now) => device.expires === null || Number.isFinite(device.expires) && device.expires > now;
// Device label: record what the browser said at pairing, so Settings can tell phone from desktop.
// No parser library: a few common cases suffice; unknown stays blank, the UI copes.
function deviceLabel(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return '';
  const platform = /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android'
    : /CrOS/.test(ua) ? 'ChromeOS'
    : /Macintosh|Mac OS X/.test(ua) ? 'macOS'
    : /Windows/.test(ua) ? 'Windows'
    : /Linux/.test(ua) ? 'Linux'
    : '';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\//.test(ua) ? 'Opera'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari'
    : '';
  return [platform, browser].filter(Boolean).join(' · ');
}
// "Permanent login" never expires, yet may never be used again after a browser change.
// So long without a heartbeat counts as abandoned — otherwise old records pile up.
const DEVICE_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
// lastSeen is only for display and pruning; no need to persist every request.
const LAST_SEEN_PERSIST_MS = 60 * 60 * 1000;
const failure = (code, status = 400) => Object.assign(new Error(code), { status });
async function hubFetch(url, options = {}, { timeout = 15000, attempts = 1 } = {}) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try { return await fetchExternal(url, { ...options, signal: AbortSignal.timeout(timeout) }); }
    catch (error) {
      last = error;
      if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 800));
    }
  }
  throw last;
}

/// How many messages the phone fetches at once; the window was always this — just cut after projecting.
const PAGE = 60;
// One bridge belongs to the existing harness. There is no second agent or data writer.
const destinationId = ({ channelId, chatKey }) => hash(JSON.stringify([channelId || 'local', chatKey || ''])).toString('hex');

export class RemoteBridge {
  context = new AsyncLocalStorage();
  catalogVersion = 0;
  undo = new Map();
  devices = new Map(); contexts = new Map(); approvals = new Map(); operations = new Map();
  admissions = new Map();
  steering = new WeakMap();
  events = []; sequence = 0; attempts = []; enabled = false; publicURL = null;
  constructor({ collaboration = false, localSpaces, desktopSpaces, linuxSettings, headless = false, bind = '127.0.0.1', dispatch, host, folders, available, showReasoning = () => false, busySource = () => 'mac', revision = () => null, livePlan = () => null, root = null, port = 39431, clock = Date.now, abilities, tasks }) {
    Object.assign(this, { localSpaces, desktopSpaces, linuxSettings, headless, bind, dispatch, host, folders, available, showReasoning, busySource, revision, livePlan, root, port, clock, abilities, tasks });
    if (collaboration && root) this.boards = new Boards(root,{
      publicURL:()=>this.tunnel?.unverified ? null : this.tunnelURL,
      network:()=>this.boardNetwork(),
    });
    this.routeVersion=0;
    this.tunnel = new TemporaryTunnel((url,reason) => {
      this.tunnelURL = url;
      this.tunnelError = reason;
      if (this.temporary) this.publicURL = url;
      clearTimeout(this.tunnelRetry);
      if (url) {
        this.retryDelay=0;
        if (this.boards?.internet && !this.boards.closed) this.boards.tick();
      } else if (reason) this.scheduleRecovery(reason);
    }, headless ? {binary:process.env.PUPU_CLOUDFLARED || fileURLToPath(new URL('../bin/cloudflared', import.meta.url))} : {allowPreview:()=>this.previewTemporary && this.temporary});
  }
  wantsTunnel() {
    return !this.closed && ((this.enabled && this.temporary) || (this.boards?.internet && !this.boards.closed));
  }
  scheduleRecovery(reason) {
    if (!this.wantsTunnel()) return;
    clearTimeout(this.tunnelRetry);
    this.retryDelay=Math.min(300000,Math.max(reason==='TUNNEL_RATE_LIMITED'?180000:10000,(this.retryDelay||0)*2));
    this.tunnelRetry=setTimeout(async()=>{
      if (!this.wantsTunnel()) return;
      try { await this.listen(); }
      catch { this.scheduleRecovery(); return; }
      if (this.wantsTunnel()) void this.tunnel.start(this.port).then(()=>{
        if (this.enabled && this.temporary) return this.persist();
      }).catch(()=>{});
    },this.retryDelay);
    this.tunnelRetry.unref();
  }
  async boardNetwork() {
    if (this.boards?.internet) {
      try { await this.listen(); }
      catch (error) { this.scheduleRecovery(); throw error; }
      if (this.boards.internet && !this.closed) await this.tunnel.start(this.port);
    } else if (!this.temporary) {
      clearTimeout(this.tunnelRetry);
      this.tunnel.stop();
    }
  }
  async persist() {
    if (this.root) await writeJson(join(this.root, 'remote-access.json'), { enabled: this.enabled, temporary: this.temporary === true, publicURL: this.temporary ? null : this.publicURL, devices: [...this.devices], operations: [...this.operations].map(([key, op]) => [key, { ...op, context: undefined }]) });
  }
  async restore() {
    if (!this.root) return;
    const saved = await readJson(join(this.root, 'remote-access.json'), null);
    // The local service always starts: the hub page (/hub) runs on 127.0.0.1 only and
    // is separate from whether this machine can be reached remotely. A failure must not
    // take the app down — chat, memory and tools don't depend on it.
    if (!this.headless) {
      try { await this.listen(); } catch (_) {
        // Keep the desktop usable even if the fixed local port is briefly held.
        // Reclaiming an orphan happens before startup; this is the fallback for
        // a port released after the app opened.
        this.retryLocal ??= setInterval(() => {
          if (this.server) { clearInterval(this.retryLocal); this.retryLocal = null; return; }
          void this.listen().then(() => {
            clearInterval(this.retryLocal); this.retryLocal = null;
          }).catch(() => {});
        }, 15000);
        this.retryLocal.unref?.();
      }
    }
    if (this.boards) {
      await this.boards.restore();
      if (this.boards.internet) void this.boardNetwork().catch(()=>{});
    }
    if (!saved) return;
    this.devices = new Map((saved.devices || []).filter(([, d]) => deviceValid(d, this.clock())));
    // Existing sessions keep their identity, expiration and device-scoped grants.
    if (this.headless) for (const device of this.devices.values()) delete device.admin;
    this.operations = new Map((saved.operations || []).map(([key, op]) => [key, { ...op, ended: true }]));
    // Linux uses the operator's current origin and starts only after restoring devices.
    if (this.headless) return;
    this.publicURL = saved.publicURL || null;
    if (saved.enabled) {
      this.enabled = true;
      if (saved.temporary) {
        this.previewTemporary=true;
        void this.temporaryURL().catch(() => {});
      }
    }
  }
  async listen(attempt = 0) {
    if (this.server) return;
    this.server = createServer((req, res) => this.handle(req, res).catch(error => {
      if (!res.headersSent) this.json(res, error.status || 400, {
        error: error.message?.match(/^[A-Z_]+$/) ? error.message : 'REQUEST_FAILED',
        ...(error.hubHint && {hint:error.hubHint}),
      });
      else res.end();
    }));
    try {
      await new Promise((resolve, reject) => {
        this.server.once('error', reject); this.server.listen(this.port, this.bind, resolve);
      });
    } catch (error) {
      this.server = null;
      if (!this.headless && error.code === 'EADDRINUSE') {
        // A timeout cannot establish ownership of another process.
        // The kernel may hold a just-released port briefly; give it a moment.
        if (attempt < 6) {
          await new Promise(resolve => setTimeout(resolve, 800));
          return this.listen(attempt + 1);
        }
      }
      throw error;
    }
    this.port = this.server.address().port;
  }
  async enable() {
    await this.listen();
    this.enabled = true;
    await this.persist(); return this.pairing();
  }
  async desktopTunnel() {
    if (!this.enabled) throw failure('REMOTE_DISABLED');
    // Keep a fixed origin active until a replacement has passed verification.
    if (this.headless || (this.publicURL && !this.temporary)) return this.temporaryURL({renew:true});
    // Manual retries should replace a stalled request, without interrupting
    // a shared board that still needs the same tunnel.
    if (this.temporary && this.tunnel.pending && !this.tunnel.ready &&
        !this.tunnel.registeredURL && !this.boards?.internet) {
      void this.tunnel.stop();
    }
    this.previewTemporary=true;
    this.tunnelError=null;
    void this.temporaryURL({renew:true}).catch(()=>{});
    await this.persist();
    return this.status();
  }
  get checkingURL() {
    return this.previewTemporary && this.enabled && this.temporary && !this.closed
      ? this.tunnel.registeredURL || null : null;
  }
  async temporaryURL({ renew = false } = {}) {
    if (!this.enabled) throw failure('REMOTE_DISABLED');
    const version=this.routeVersion;
    // A first desktop request expresses ongoing intent. An undelivered WeChat
    // invitation or failed switch from a fixed origin must not enable exposure.
    const replace=renew && (this.temporary===true || !this.boards?.internet);
    if (!this.headless && !this.publicURL) this.temporary=true;
    clearTimeout(this.tunnelRetry);
    const url = await this.tunnel.start(this.port, { renew: replace });
    if (!this.enabled || this.closed || version!==this.routeVersion) throw failure('REMOTE_DISABLED');
    this.publicURL = this.tunnelURL || url || this.publicURL;
    this.temporary = true;
    await this.persist();
    return this.status();
  }
  pairing() {
    if (!this.enabled) throw failure('REMOTE_DISABLED');
    this.code = String(randomInt(0, 1000000000)).padStart(9, '0') + String(randomInt(0, 1000)).padStart(3, '0');
    this.codeExpires = this.clock() + 300000;
    return { ...this.status(), code: this.code, codeExpires: this.codeExpires };
  }
  // ---- Hub (local page listing several machines) ----
  hubPath() { return this.root ? join(this.root, 'hub.json') : null; }
  async readHub() {
    const path = this.hubPath();
    const saved = path ? await readJson(path, null) : null;
    const machines = Array.isArray(saved?.machines) ? saved.machines : [];
    return { machines: machines.filter(m => m && typeof m.id === 'string' && typeof m.url === 'string') };
  }
  async writeHub(data) {
    const path = this.hubPath();
    if (path) await writeJson(path, { machines: data.machines });
  }
  /// Exchange a pairing code for a cookie; holding it lets the hub probe online state.
  async pairWith(base, code, request = hubFetch) {
    const temporary=new URL(base).hostname.endsWith('.trycloudflare.com');
    const issue=(name,status,hint)=>Object.assign(failure(name,status),{hubHint:hint});
    const unreachable=()=>temporary
      ? issue('HUB_TUNNEL_UNREACHABLE',502,tr('临时地址无法访问，请在对方 Pupu 确认最新地址后重试。'))
      : issue('HUB_UNREACHABLE',502,tr('无法连接这台 Pupu，请检查地址、网络和远程连接设置。'));
    let response,value;
    try {
      response=await request(base+'/api/pair',{
        method:'POST', redirect:'manual',
        headers:{'Content-Type':'application/json',Origin:base},
        body:JSON.stringify({code}),
      }, { timeout: 20000, attempts: 2 });
      if (response.status===403 || response.ok) value=await response.json();
      else await response.body?.cancel();
    } catch (error) {
      if (error.name==='TimeoutError' || ['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT'].includes(error.cause?.code))
        throw issue('HUB_TIMEOUT',504,tr('连接超时，请检查网络后重试。'));
      throw unreachable();
    }
    if (response.status===429) throw issue('HUB_PAIR_RATE_LIMIT',429,tr('请求过于频繁，请稍后重试。'));
    if (response.status===403 && value?.error==='PAIR_CODE_INVALID')
      throw issue('HUB_PAIR_FAILED',403,tr('配对码不正确或已过期，请重新生成。'));
    if (!response.ok) throw unreachable();
    // Cloudflare or another proxy may prepend its own cookie; find ours among all
    // Set-Cookie headers instead of assuming it is the first one.
    const cookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie') || ''];
    const token = cookies.map(value => /(?:^|[;,]\s*)pupu_remote=([^;]+)/.exec(value)?.[1]).find(Boolean);
    if (!token || !value?.csrf) throw unreachable();
    return {token,csrf:value.csrf};
  }
  /// Probe = online: no answer is offline, 401 means the peer forgot us. Also check
  /// whether a turn is running, for the card's busy/idle state.
  async probe(machine) {
    const base = { id: machine.id, name: machine.name, url: machine.url, checkedAt: this.clock() };
    try {
      const response = await hubFetch(`${machine.url}/api/state`, {
        redirect:'manual',
        headers: machine.token ? { Cookie: `pupu_remote=${machine.token}` } : {},
      }, { timeout: 5000, attempts: 1 });
      if (!response.ok) return { ...base, online: false, busy: false, needsPair: response.status === 401 };
      const value = await response.json();
      const busy = Array.isArray(value.active) && value.active.length > 0;
      return { ...base, online: true, busy, needsPair: false };
    } catch {
      return { ...base, online: false, busy: false, needsPair: false };
    }
  }
  async handleHub(req, res, url) {
    const local = new URL(`http://127.0.0.1:${this.port}`).host;
    if (req.headers.host !== local) throw failure('INVALID_HOST', 403);
    const data = await this.readHub();
    if (req.method === 'GET' && url.pathname === '/api/hub') {
      return this.json(res, 200, { machines: await Promise.all(data.machines.map(m => this.probe(m))) });
    }
    if (req.method === 'GET' && url.pathname === '/api/hub/open') {
      // The jump hands over the cookie so the browser needn't pair again. The cost: the
      // token appears in the URL (local history; no Referer leak).
      const machine = data.machines.find(m => m.id === url.searchParams.get('id'));
      if (!machine || !machine.token) throw failure('HUB_MACHINE_INVALID');
      const back = `http://127.0.0.1:${this.port}/hub`;
      res.writeHead(302, { Location: `${machine.url}/api/adopt?token=${encodeURIComponent(machine.token)}&hub=${encodeURIComponent(back)}&name=${encodeURIComponent(machine.name)}` });
      res.end(); return;
    }
    if (req.method !== 'POST') throw failure('METHOD_NOT_ALLOWED', 405);
    const body = await this.body(req);
    if (url.pathname === '/api/hub/add') {
      const name = String(body.name || '').trim().slice(0, 40) || 'Pupu';
      const raw = String(body.url || '').trim();
      const code = String(body.code || '').trim();
      let target; try { target = new URL(raw); } catch { throw failure('HUB_URL_INVALID'); }
      if (!/^https?:$/.test(target.protocol) || target.username || target.password || target.search || target.hash) throw failure('HUB_URL_INVALID');
      const base = (target.origin + target.pathname).replace(/\/$/, '');
      if (data.machines.some(m => m.url === base)) throw failure('HUB_DUPLICATE');
      const paired = await this.pairWith(base, code);
      data.machines.push({ id: randomBytes(8).toString('hex'), name, url: base, token: paired.token, csrf: paired.csrf, addedAt: this.clock() });
      await this.writeHub(data);
      return this.json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/hub/reconnect') {
      // A quick tunnel gets a new domain on restart, so an old address dies: allow changing
      // the address and re-taking credentials instead of deleting the record.
      const machine = data.machines.find(m => m.id === String(body.id || ''));
      if (!machine) throw failure('HUB_MACHINE_INVALID');
      const raw = String(body.url || '').trim();
      const code = String(body.code || '').trim();
      let target; try { target = new URL(raw); } catch { throw failure('HUB_URL_INVALID'); }
      if (!/^https?:$/.test(target.protocol) || target.username || target.password || target.search || target.hash) throw failure('HUB_URL_INVALID');
      const base = (target.origin + target.pathname).replace(/\/$/, '');
      const paired = await this.pairWith(base, code);
      machine.url = base; machine.token = paired.token; machine.csrf = paired.csrf;
      await this.writeHub(data);
      return this.json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/hub/rename') {
      const machine = data.machines.find(m => m.id === String(body.id || ''));
      const name = String(body.name || '').trim().slice(0, 40);
      if (!machine || !name) throw failure('HUB_MACHINE_INVALID');
      machine.name = name;
      await this.writeHub(data);
      return this.json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/hub/remove') {
      data.machines = data.machines.filter(m => m.id !== String(body.id || ''));
      await this.writeHub(data);
      return this.json(res, 200, { ok: true });
    }
    throw failure('UNKNOWN_HUB_ACTION', 404);
  }
  status() {
    this.pruneIdleDevices();
    const reconnecting=!!(this.temporary && (!this.publicURL || this.tunnel.unverified));
    return { enabled: this.enabled, localURL: `http://127.0.0.1:${this.port}`, publicURL: reconnecting ? null : this.publicURL,
      temporary: this.temporary === true,
      reconnecting,
      generating: reconnecting && !!this.tunnel.process && !this.checkingURL && !this.publicURL,
      generationFailed: reconnecting && !this.tunnel.process && !!this.tunnelError,
      checkingURL: reconnecting ? this.checkingURL : null,
      rateLimited: reconnecting && this.tunnelError==='TUNNEL_RATE_LIMITED',
      codeExpires: this.code && this.codeExpires > this.clock() ? this.codeExpires : null,
      devices: [...this.devices.values()].map(d => ({ id: d.id, label: d.label || '', createdAt: d.createdAt, expires: d.expires, lastSeen: d.lastSeen ?? d.createdAt })) };
  }
  setURL(raw) {
    // Validate first. A mistyped domain must not interrupt a working link.
    let origin = null;
    if (raw !== '') {
      if (typeof raw !== 'string' || !/^https:\/\/[^/\\?#@\s]+\/?$/i.test(raw)) throw failure('INVALID_PUBLIC_URL');
      let url;
      try { url = new URL(raw); } catch { throw failure('INVALID_PUBLIC_URL'); }
      if (url.port || !url.hostname || url.hostname.endsWith('.trycloudflare.com')) throw failure('INVALID_PUBLIC_URL');
      origin = url.origin;
    }
    this.routeVersion++;
    if (!this.boards?.internet) {
      clearTimeout(this.tunnelRetry);
      this.tunnel.stop();
    }
    this.publicURL = origin;
    this.previewTemporary=false;
    this.temporary = false;
    return this.status();
  }
  async revoke(id) {
    for (const [key, device] of this.devices) if (!id || device.id === id) this.devices.delete(key);
    for (const [key, entry] of this.contexts) if (!this.deviceById(entry.deviceId)) {
      this.cancelContext(key); if (entry.runId) this.dispatch({ method: 'abort', requestId: entry.runId });
    }
    await this.persist(); return this.status();
  }
  async disable() {
    this.enabled = false; this.code = null;
    this.routeVersion++;
    if (!this.boards?.internet) {
      clearTimeout(this.tunnelRetry);
      this.tunnel.stop();
    }
    if (this.temporary) this.publicURL = null;
    this.previewTemporary=false;
    this.temporary = false;
    // Keep the loopback renderer and hub available while remote routes are off.
    if (this.localSpaces || this.boards) {
      await this.revoke();
      return this.status();
    }
    try { await this.revoke(); } finally { await new Promise(resolve => this.server ? this.server.close(resolve) : resolve()); this.server = null; }
    return this.status();
  }
  close() {
    this.closed=true;
    clearTimeout(this.tunnelRetry);
    clearInterval(this.retryLocal);
    this.retryLocal=null;
    this.boards?.close();
    const stopped=this.tunnel.stop();
    this.cancelActive();
    this.server?.close();
    return stopped;
  }
  deviceById(id) { return [...this.devices.values()].find(d => d.id === id && deviceValid(d, this.clock())); }
  /// Device active: record this heartbeat and prune stale ones.
  touchDevice(id) {
    const device = this.deviceById(id);
    if (!device) return null;
    const now = this.clock();
    device.lastSeen = now;
    if (now - (device.persistedAt ?? 0) > LAST_SEEN_PERSIST_MS) {
      device.persistedAt = now;
      void this.persist();
    }
    this.pruneIdleDevices(now);
    return device;
  }
  pruneIdleDevices(now = this.clock()) {
    const cutoff = now - DEVICE_IDLE_MS;
    let dropped = false;
    for (const [key, device] of this.devices) {
      const seen = device.lastSeen ?? device.createdAt;
      if (Number.isFinite(seen) && seen < cutoff) { this.devices.delete(key); dropped = true; }
    }
    if (dropped) void this.persist();
    return dropped;
  }
  newContext(device, runId = null, locale = null) {
    const key = randomBytes(24).toString('hex'); this.contexts.set(key, { deviceId: device.id, runId, locale }); return key;
  }
  cancelActive(runId) {
    for (const [key, context] of this.contexts) if (!runId || context.runId === runId) this.cancelContext(key);
  }
  cancelContext(key) {
    this.contexts.delete(key);
    for (const entry of this.approvals.values()) if (entry.context === key) entry.finish({ approved: false });
  }
  // Host receives an opaque context only through its private stdin pipe. Web clients cannot manufacture one.
  hostArgs(args) { const key = this.context.getStore(); if (key && (!this.contexts.has(key) || !this.touchDevice(this.contexts.get(key).deviceId))) throw failure('REMOTE_AUTH_EXPIRED'); return key ? { ...args, _remoteContext: key, _locale: this.contexts.get(key).locale || undefined } : args; }
  async prompt(payload) {
    const context = this.contexts.get(payload.context);
    if (!context || !this.touchDevice(context.deviceId)) throw failure('REMOTE_AUTH_EXPIRED');
    if (typeof payload.detail !== 'string' || payload.detail.length > 200000 || String(payload.title || '').length > 500) throw failure('APPROVAL_TOO_LARGE');
    if (this.approvals.size >= 16) throw failure('TOO_MANY_APPROVALS');
    const id = randomBytes(24).toString('hex');
    // A folder is only offered when the Mac says the prompt is folder-wide (commands). The
    // phone may then answer "always allow this folder"; the Mac stores that in the same list its
    // own always-allow uses, so it stays revocable from the Mac.
    const folder = typeof payload.folder === 'string' && absoluteHostPath(payload.folder) ? payload.folder.slice(0, 4096) : '';
    const trustLabel = payload.canTrust === true && typeof payload.trustLabel === 'string' ? payload.trustLabel.slice(0, 100) : '';
    const trustScope = trustLabel && typeof payload.trustScope === 'string' ? payload.trustScope.slice(0, 2000) : '';
    const canTrust = payload.canTrust === true && (folder !== '' || trustLabel !== '');
    return new Promise(resolve => {
      const timer = setTimeout(() => finish({ approved: false }), 240000); timer.unref();
      const finish = value => { clearTimeout(timer); this.approvals.delete(id); resolve(value); };
      this.approvals.set(id, { id, deviceId: context.deviceId, context: payload.context, runId: context.runId, title: String(payload.title || '').slice(0, 500), detail: String(payload.detail || '').slice(0, 200000), windows: Array.isArray(payload.windows) ? payload.windows : [], folder, canTrust, trustLabel, trustScope, expires: this.clock() + 240000, finish });
    });
  }
  catalogChanged() { this.catalogVersion++; }
  publish(event) {
    if (event.channel || event.dream || event.notice || event.run?.phase === 'ended' || event.remoteTurn?.phase === 'done') this.catalogChanged();
    // Private host traffic, configuration and credentials never leave the local pipe.
    if (typeof event.id !== 'string' || !event.id.startsWith('remote_')) return;
    const operation = [...this.operations.values()].find(item => item.runId === event.id);
    if (!operation) return;
    // Progress is a snapshot, scoped to this device. Don't forward private drafts or helper prompts.
    const step = event.thinking;
    if (Number.isInteger(step?.round) && Number.isInteger(step.total)) {
      if (operation.round !== step.round) {
        operation.roundStartedAt = this.clock();
        operation.replying = false;
      }
      operation.round = step.round;
      operation.total = step.total;
      if (step.phase === 'done' && Number.isFinite(step.seconds)) {
        (operation.timings ??= {})[step.round] = step.seconds;
      }
    }
    if (Array.isArray(event.helper)) operation.helpers = event.helper.length;
    if (typeof event.delta === 'string') operation.replying = true;
    let safe = { id: event.id };
    if (Array.isArray(event.attachmentResult)) {
      safe.attachments = event.attachmentResult.slice(0, 5).map(({ id, name, status, reason }) => ({
        id, name, status, reason: typeof reason === 'string' ? reason.slice(0, 300) : undefined,
      }));
    }
    if (typeof event.delta === 'string') safe.delta = event.delta;
    if (typeof event.assistantMessage === 'string') safe.assistantMessage = event.assistantMessage;
    if ('result' in event || 'error' in event) {
      safe.ended = true; safe.error = event.error;
      safe.reply = typeof event.result?.text === 'string' ? event.result.text : '';
      operation.ended = true; this.cancelContext(operation.context); void this.persist().catch(() => {});
    }
    if (Object.keys(safe).length > 1) { this.events.push({ seq: ++this.sequence, deviceId: operation.deviceId, sessionId: operation.sessionId, ...safe }); if (this.events.length > 1000) this.events.shift(); }
  }
  json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); }
  async body(req, limit = 240000) {
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw failure('JSON_REQUIRED', 415);
    let body = ''; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > limit) throw failure('BODY_TOO_LARGE', 413); }
    try { return JSON.parse(body); } catch { throw failure('INVALID_JSON'); }
  }
  pendingTaskCards(device) {
    if (!this.tasks) return [];
    const cards = [];
    let offset = 0;
    do {
      const page = this.tasks.listTasks({ offset, limit: 100, attentionOnly: true });
      for (const task of page.tasks) {
        if (!['waiting_approval', 'waiting_environment', 'needs_verification', 'budget_exhausted'].includes(task.status)) continue;
        const boundHere = task.approvalDeviceId === device.id;
        cards.push({ id: task.id, title: task.title, status: task.status, boundHere,
          approval: boundHere ? task.approval || null : null });
      }
      if (!(page.nextOffset > offset)) break;
      offset = page.nextOffset;
    } while (true);
    return cards;
  }
  // A native launch grants one registered space, never a paired session.
  localTickets = new Map();
  async openLocalSpace(id) {
    await this.localSpaces.target(id, () => true);
    await this.listen();
    const ticket = randomBytes(32).toString('base64url');
    for (const [key, grant] of this.localTickets) {
      if (grant.expires <= this.clock()) this.localTickets.delete(key);
    }
    if (this.localTickets.size >= 32) this.localTickets.delete(this.localTickets.keys().next().value);
    this.localTickets.set(ticket, {id, expires:this.clock() + 60000});
    return {url:`http://127.0.0.1:${this.port}/local-space#${ticket}`};
  }
  async saveMacSpace(body,device,authorized) {
    const {spaceId, storage, storageRevision} = body;
    const registry = this.desktopSpaces;
    const item = await registry.target(spaceId,authorized);
    const {storageKeys:keys} = await registry.spaces.bundle(spaceId);
    if (!keys?.length || !Array.isArray(storage) || storage.length > keys.length ||
        !storage.every(pair=>Array.isArray(pair) && pair.length===2 && keys.includes(pair[0]) && typeof pair[1]==='string') ||
        new Map(storage).size!==storage.length || Buffer.byteLength(JSON.stringify(storage))>160*1024) throw Error('SPACE_QUOTA');
    const context = this.newContext(device,null,resolveLocale(body.locale));
    try {
      const access = extra => this.context.run(context,()=>this.host('remoteSpaceStorage',{spaceId,keys,...extra}));
      const pairs = await access({});
      if (!Array.isArray(pairs)) throw Error('SPACE_UNAVAILABLE');
      const previous = pairs.filter(pair=>keys.includes(pair[0]));
      const revision = storageVersion(keys,previous);
      const next = storageVersion(keys,storage);
      if (await registry.target(spaceId,authorized)!==item) throw Error('SPACE_UNAVAILABLE');
      if (body.retry === true && revision===next) return {storageRevision:next};
      if (revision!==storageRevision || await access({previous,storage})!==true) throw Error('SPACE_CONFLICT');
      return {storageRevision:next};
    } finally { this.cancelContext(context); }
  }

  async localQuery(req, res) {
    const body = await this.body(req);
    const grant = this.localTickets.get(body.ticket);
    if (!grant || grant.expires <= this.clock()) throw failure('SPACE_UNAVAILABLE',403);
    const authorized = () => this.localTickets.get(body.ticket) === grant && grant.expires > this.clock();
    const spaceId = grant.id;
    if (body.method === 'open' && !grant.active) {
      this.localTickets.delete(body.ticket);
      const ticket = randomBytes(32).toString('base64url');
      this.localTickets.set(ticket, {active:true,id:spaceId,expires:this.clock()+86400000});
      const item = await this.localSpaces.target(spaceId, () => true);
      return this.json(res,200,{ticket, item:{id:spaceId,title:item.title}});
    }
    if (!grant.active || body.spaceId !== spaceId) throw failure('SPACE_UNAVAILABLE',403);
    try {
      await this.localSpaces.target(spaceId, authorized);
      if (body.method === 'save') return this.json(res,200,await this.localSpaces.request({...body, action:'save'}, authorized));
      if (['space_bundle','preview_space','touch_space','space_resource'].includes(body.method)) {
        const result = await this.dispatch(body,true);
        if (authorized()) return this.json(res,200,result);
      }
    } catch (error) {
      if (['SPACE_QUOTA','SPACE_CONFLICT'].includes(error.message)) throw failure(error.message,409);
    }
    throw failure('SPACE_UNAVAILABLE',403);
  }
  async handle(req, res) {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const local = `http://127.0.0.1:${this.port}`;
    const url = new URL(req.url, local);
    // The hub is local-only and unrelated to remote access: allow it even when remote is
    // off, for 127.0.0.1 hub and its assets only.
    // The desktop hub trusts a local operator. A container port must not expose it.
    if (this.headless && (url.pathname === '/hub' || url.pathname === '/hub.js' ||
        url.pathname.startsWith('/api/hub'))) throw failure('NOT_FOUND', 404);
    // A probe may arrive before registration or while only board sync is active.
    if (this.tunnel.respond?.(req,res)) return;
    const onLoopback = req.headers.host === new URL(local).host;
    if (this.boards && url.pathname === boardPath) {
      if (req.method !== 'POST' || req.headers.origin || !this.boards.internet ||
          !this.tunnelURL || req.headers.host !== new URL(this.tunnelURL).host) throw failure('NOT_FOUND',404);
      try { return this.json(res,200,await this.boards.receive(await this.body(req,maxBody),true)); }
      catch { throw failure('BOARD_DENIED',403); }
    }
    const boardPage = this.boards && ['/boards','/markdown.js','/boards.js','/boards-theme.js','/boards.css','/localization.json','/pupu-ink.png','/pupu-paper.png'].includes(url.pathname);
    const boardControl = this.boards && url.pathname === '/api/boards';
    const hubRoute = url.pathname === '/hub' || url.pathname === '/hub.js'
      || url.pathname === '/style.css' || url.pathname === '/toast.js'
      || url.pathname === '/pupu-idle.png' || url.pathname === '/pupu-working.png'
      || url.pathname.startsWith('/api/hub');
    const localSpace = this.localSpaces && onLoopback && ['/local-space','/api/local-space','/markdown.js','/app.js','/icons.svg','/space-frame','/localization.json','/pupu.png','/pupu-ink.png','/favicon-32.png','/manifest.webmanifest'].includes(url.pathname);
    if (!this.enabled && !localSpace && !(onLoopback && (hubRoute || boardPage || boardControl))) throw failure('REMOTE_DISABLED', 503);
    const origins = [local, this.publicURL, this.checkingURL].filter(Boolean);
    // Ignore X-Forwarded-Host/Origin. Only a locally configured exact public hostname is accepted.
    const expected = origins.find(origin => new URL(origin).host === req.headers.host);
    if (!expected) throw failure('INVALID_HOST', 403);
    if (req.method === 'POST' && req.headers.origin !== expected) throw failure('INVALID_ORIGIN', 403);
    const pairedBoard = this.headless || !onLoopback || url.searchParams.get('paired') === '1';
    if (boardControl && !pairedBoard) {
      if (!onLoopback || req.socket.remoteAddress !== '127.0.0.1' || req.headers['cf-ray'] ||
          req.headers.forwarded || req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] ||
          req.method !== 'POST') throw failure('BOARD_DENIED',403);
      return this.json(res,200,await this.boards.action(await this.body(req,24000)));
    }
    if (localSpace && url.pathname === '/api/local-space' && req.method === 'POST') return this.localQuery(req,res);
    if (localSpace && url.pathname === '/local-space') url.pathname = '/';
    // Contains only the renderer. Space data is delivered separately via a
    // paired POST, never interpolated into the control page or a navigable URL.
    if (req.method === 'GET' && url.pathname === '/space-frame') {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Content-Security-Policy', [
        "sandbox allow-scripts", "default-src 'none'", "frame-ancestors 'self'",
        "script-src 'unsafe-inline' blob: data:", "style-src 'unsafe-inline' blob: data:",
        "img-src blob: data:", "font-src blob: data:", "connect-src blob: data:",
        "base-uri 'none'", "form-action 'none'", "worker-src 'none'",
      ].join('; '));
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=()');
      res.setHeader('X-DNS-Prefetch-Control', 'off');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      const [shell, actions] = await Promise.all(['space-frame.html', 'space-actions.js'].map(
        name => readFile(new URL('./remote-web/' + name, import.meta.url), 'utf8')));
      res.end(shell.replace('/*SPACE_ACTIONS*/', () => actions));
      return;
    }
    // Only the public shell and approved icon assets are available before pairing.
    const staticFiles = {
      '/markdown.js': ['markdown.js','text/javascript; charset=utf-8'],
      '/boards': ['boards.html','text/html; charset=utf-8'],
      '/boards.js': ['boards.js','text/javascript; charset=utf-8'],
      '/boards-theme.js': ['boards-theme.js','text/javascript; charset=utf-8'],
      '/boards.css': ['boards.css','text/css; charset=utf-8'],
      '/': ['index.html', 'text/html; charset=utf-8'],
      '/toast.js': ['toast.js', 'text/javascript; charset=utf-8'],
      '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
      '/localization.json': ['localization.json', 'application/json; charset=utf-8'],
      '/style.css': ['style.css', 'text/css; charset=utf-8'],
      '/hub': ['hub.html', 'text/html; charset=utf-8'],
      '/hub.js': ['hub.js', 'text/javascript; charset=utf-8'],
      '/pupu-idle.png': ['pupu-idle.png', 'image/png'],
      '/pupu-working.png': ['pupu-working.png', 'image/png'],
      '/icons.svg': ['icons.svg', 'image/svg+xml'],
      '/pupu.png': ['pupu.png', 'image/png'],
      '/pupu-ink.png': ['pupu-ink.png', 'image/png'],
      '/pupu-paper.png': ['pupu-paper.png', 'image/png'],
      '/favicon.ico': ['favicon.ico', 'image/vnd.microsoft.icon'],
      '/favicon-32.png': ['favicon-32.png', 'image/png'],
      '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
      '/icon-256.png': ['icon-256.png', 'image/png'],
      '/icon-512.png': ['icon-512.png', 'image/png'],
      '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
    };
    const asset = Object.hasOwn(staticFiles, url.pathname) ? staticFiles[url.pathname] : null;
    if (req.method === 'GET' && asset) {
      const [name, type] = asset;
      res.writeHead(200, { 'Content-Type': type });
      const bytes = await readFile(new URL(`./remote-web/${name}`, import.meta.url));
      if (['index.html', 'boards.html'].includes(name)) {
        const host = this.headless ? 'linux' : this.localSpaces ? 'windows' : 'mac';
        const paired = name === 'boards.html' && pairedBoard ? ' data-paired="1"' : '';
        res.end(bytes.toString().replace('<html ', `<html data-host="${host}"${paired} `));
      } else res.end(bytes);
      return;
    }
    if (url.pathname.startsWith('/api/hub')) return this.handleHub(req, res, url);
    // Other machines exchange a hub token for a cookie; no token falls back to normal
    // pairing. This endpoint must run before the auth check — the token is the credential.
    if (req.method === 'GET' && url.pathname === '/api/adopt') {
      const token = url.searchParams.get('token') || '';
      const key = hash(token).toString('hex');
      const device = this.devices.get(key);
      if (!device || !deviceValid(device, this.clock())) throw failure('PAIR_REQUIRED', 401);
      device.lastSeen = this.clock();
      const maxAge = device.expires === null ? 34560000 : Math.max(0, Math.floor((device.expires - this.clock()) / 1000));
      res.setHeader('Set-Cookie', `pupu_remote=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${expected.startsWith('https:') ? '; Secure' : ''}`);
      // Redirect back with the origin so that page shows back to hub. Only accept the
      // http(s) origin we passed in; otherwise treat it as a direct browser visit.
      const hub = url.searchParams.get('hub') || '';
      const name = (url.searchParams.get('name') || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
      const params = [];
      if (/^https?:\/\/[^\s]+$/.test(hub)) params.push(`hub=${encodeURIComponent(hub)}`);
      if (name) params.push(`name=${encodeURIComponent(name)}`);
      res.writeHead(302, { Location: `/${params.length ? '?' + params.join('&') : ''}` }); res.end(); return;
    }
    if (req.method === 'POST' && url.pathname === '/api/pair') {
      this.attempts = this.attempts.filter(t => t > this.clock() - 600000);
      if (this.attempts.length >= 5) throw failure('PAIR_RATE_LIMIT', 429);
      this.attempts.push(this.clock());
      const body = await this.body(req);
      if (!this.code || this.codeExpires <= this.clock() || !equal(hash(String(body.code)), hash(this.code))) throw failure('PAIR_CODE_INVALID', 403);
      const lifetime = body.lifetime ?? 'permanent';
      if (!['permanent', '24h'].includes(lifetime)) throw failure('INVALID_LOGIN_LIFETIME');
      const token = randomBytes(32).toString('base64url');
      const now = this.clock();
      const device = { id: randomBytes(16).toString('hex'), csrf: randomBytes(24).toString('hex'), createdAt: now, lastSeen: now, expires: lifetime === '24h' ? now + 86400000 : null, label: deviceLabel(req.headers['user-agent']) };
      this.devices.set(hash(token).toString('hex'), device); this.code = null;
      this.tunnel.confirmAccess?.(expected);
      await this.persist();
      res.setHeader('Set-Cookie', `pupu_remote=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${device.expires === null ? 34560000 : 86400}${expected.startsWith('https:') ? '; Secure' : ''}`);
      this.json(res, 200, { csrf: device.csrf }); return;
    }
    const token = /(?:^|;\s*)pupu_remote=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
    const device = this.devices.get(hash(token).toString('hex'));
    if (!device || !deviceValid(device, this.clock())) throw failure('PAIR_REQUIRED', 401);
    this.tunnel.confirmAccess?.(expected);
    // Phone image fetch: images stay out of the message list (near 1MB each). Fetched by
    // session + message + index. Args are id-shaped only, no paths; missing -> 404.
    if (req.method === 'GET' && url.pathname === '/api/image') {
      const sessionId = String(url.searchParams.get('sessionId') || '');
      const messageId = String(url.searchParams.get('messageId') || '');
      const index = Number(url.searchParams.get('index') ?? 0);
      const shaped = value => /^[\w-]{1,64}$/.test(value);
      if (!shaped(sessionId) || !shaped(messageId) || !Number.isSafeInteger(index) || index < 0 || index > 8) throw failure('IMAGE_NOT_FOUND', 404);
      let image;
      // Must use the read-only query path: the main handler returns nothing (one stdout
      // line), so images taken from there were always empty.
      try { image = await this.dispatch({ method: 'message_image', sessionId, messageId, index }, true); }
      catch { throw failure('IMAGE_NOT_FOUND', 404); }
      const base64 = typeof image?.data === 'string' ? image.data : '';
      const bytes = base64 ? Buffer.from(base64, 'base64') : Buffer.alloc(0);
      if (!bytes.length) throw failure('IMAGE_NOT_FOUND', 404);
      const mimeType = typeof image.mimeType === 'string' && /^image\/[a-z0-9.+-]{1,40}$/i.test(image.mimeType) ? image.mimeType : 'application/octet-stream';
      // An image never changes once written, so cache long; private keeps it on this device.
      res.writeHead(200, { 'Content-Type': mimeType, 'Content-Length': bytes.length,
        'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
      res.end(bytes); return;
    }
    if (req.method === 'POST' && (!device.csrf || req.headers['x-pupu-csrf'] !== device.csrf)) throw failure('CSRF_INVALID', 403);
    if (boardControl) {
      // Shared boards are a collaboration surface for every paired device on this host,
      // not a host-administration action. CSRF and an active device session are still required.
      if (!this.enabled || (this.headless && !this.linuxSettings)) throw failure('BOARD_DENIED',403);
      if (req.method === 'GET') return this.json(res,200,{csrf:device.csrf});
      if (req.method !== 'POST') throw failure('BOARD_DENIED',403);
      const input=await this.body(req,24000);
      if (!this.deviceById(device.id)) throw failure('BOARD_DENIED',403);
      return this.json(res,200,await this.boards.action(input));
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      if (this.linuxSettings) this.touchDevice(device.id);
      // Browsers cap persistent cookies. Renew on use; the host-side permanent grant
      // has no deadline and is always revocable from the Mac.
      if (device.expires === null) res.setHeader('Set-Cookie', `pupu_remote=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=34560000${expected.startsWith('https:') ? '; Secure' : ''}`);
      const after = Number(url.searchParams.get('after') || 0);
      // The phone asks about the one session it is showing. A revision is durable, so a reply that
      // lands entirely between two polls is still visible on the next one; a transient busy flag
      // was not enough. Unknown or malformed ids simply yield a null revision, never an error.
      const asked = String(url.searchParams.get('session') || '');
      const session = /^[\w-]+$/.test(asked) ? { id: asked, revision: await this.revision(asked) } : null;
      const plan = session && this.livePlan(asked);
      if (plan?.sessionId === asked && plan.items?.length) session.plan = plan;
      const approvals = [...this.approvals.values()].filter(a => a.deviceId === device.id).map(({ finish, deviceId, context, ...rest }) => rest);
      const live = [...this.operations.values()].find(op => op.deviceId === device.id && !op.ended);
      const remoteBusy = !live && [...this.operations.values()].some(op => !op.ended);
      const available = !remoteBusy && this.available();
      const progress = live ? { runId: live.runId, round: live.round, total: live.total, timings: live.timings,
        helpers: live.helpers, replying: live.replying, seconds: Math.max(0, Math.floor((this.clock() - (live.roundStartedAt ?? live.startedAt)) / 1000)) } : null;
      this.json(res, 200, { ...(this.linuxSettings && { linux: { configured:this.linuxSettings.snapshot().configured } }), progress, busySource: remoteBusy ? 'remote' : !available && !live ? this.busySource() : null,
        showReasoning: this.showReasoning(), deviceId: device.id, csrf: device.csrf, cursor: this.sequence, catalogVersion: this.catalogVersion,
        activeSession: live?.sessionId || null,
        session, gap: after > this.sequence || after > 0 && after < (this.events[0]?.seq || 0) - 1, events: this.events.filter(e => e.deviceId === device.id && e.seq > after).map(({ deviceId, ...e }) => e), approvals, scheduledTasks: this.pendingTaskCards(device),
        folders: this.folders(), available, sharedSpace: this.boards?.status() ?? { unread: 0, decisions: 0, total: 0 }, receipts: [...this.operations].filter(([key, o]) => o.deviceId === device.id && !this.admissions.has(key)).map(([key, o]) => ({ requestId: key.slice(device.id.length + 1), runId: o.runId, ended: o.ended })), active: [...this.operations.values()].filter(o => o.deviceId === device.id && !o.ended).map(o => o.runId) }); return;
    }
    if (req.method !== 'POST') throw failure('NOT_FOUND', 404);
    const body = await this.body(req, url.pathname === '/api/send' ? MAX_SEND_BODY : 240000);
    // Reading the body and waiting for user confirmation can outlive the pairing.
    const authorized = () => this.deviceById(device.id) === device;
    if (!authorized()) throw failure('PAIR_REQUIRED', 401);
    const desktopAction = this.desktopSpaces && url.pathname === '/api/space-action';
    if (desktopAction || (this.linuxSettings && url.pathname === '/api/linux/spaces')) {
      try {
        if (desktopAction && !['save','trigger'].includes(body.action)) throw Error('SPACE_TASK_DENIED');
        const result = desktopAction && !this.localSpaces && body.action === 'save'
          ? await this.saveMacSpace(body,device,authorized)
          : await (desktopAction ? this.desktopSpaces : this.linuxSettings.spaces).request(body,authorized);
        if (!authorized()) throw Error('ACCESS_REVOKED');
        this.json(res, 200, result);
      } catch (e) {
        if (!authorized()) throw failure('PAIR_REQUIRED', 401);
        if (e.message === 'SPACE_CONFLICT') throw failure(e.message, 409);
        throw failure(['SPACE_TASK_DENIED','SPACE_QUOTA','DUPLICATE','NO_ENTRY'].includes(e.message)
          ? e.message : 'SPACE_UNAVAILABLE', 400);
      }
      return;
    }
    if (this.linuxSettings && ['/api/linux','/api/linux/channels','/api/linux/extensions','/api/linux/workspace'].includes(url.pathname)) {
      if (url.pathname === '/api/linux/workspace') {
        try {
          const result = await this.linuxSettings.workspace(body, authorized);
          if (!authorized()) throw Error('ACCESS_REVOKED');
          this.json(res, 200, result);
        } catch (e) {
          if (!authorized()) throw failure('PAIR_REQUIRED', 401);
          throw failure(e.message === 'WORKSPACE_BUSY' ? 'WORKSPACE_BUSY' : 'WORKSPACE_INVALID', 400);
        }
        return;
      }
      if (url.pathname === '/api/linux/extensions') {
        try {
          const result = await this.linuxSettings.extensions(body, device.id, authorized);
          if (!authorized()) throw Error('ACCESS_REVOKED');
          this.json(res, 200, result);
        } catch (e) {
          if (!authorized()) throw failure('PAIR_REQUIRED', 401);
          throw failure(/^(EXT_|SEARCH_|SKILL_)[A-Z_0-9]+$/.test(e.message) ? e.message : 'EXT_FAILED', 400);
        }
        return;
      }
      if (url.pathname === '/api/linux/channels') {
        try {
          const data = await this.linuxSettings.channels(body, device.id, authorized);
          if (!authorized()) throw Error('ACCESS_REVOKED');
          this.json(res, 200, data);
        } catch (e) {
          if (!authorized()) throw failure('PAIR_REQUIRED',401);
          const safe = ['CHANNEL_BUSY','MODEL_NOT_CONFIGURED','CHANNEL_QR_EXPIRED'].includes(e.message);
          throw failure(safe ? e.message : 'CHANNEL_FAILED', 400);
        }
        return;
      }
      if (body.action === 'discover') {
        const result = await this.linuxSettings.discover(body);
        if (!authorized()) throw failure('PAIR_REQUIRED',401);
        this.json(res, 200, result);
        return;
      }
      if (body.action === 'diagnostics') {
        const result = await this.linuxSettings.diagnostics();
        if (!authorized()) throw failure('PAIR_REQUIRED',401);
        this.json(res,200,result);
        return;
      }
      if (['configure','test','switch','remove','helper'].includes(body.action)) {
        await this.linuxSettings.configure(body, authorized);
      } else if (body.action === 'revoke') {
        if (!body.id || body.id === device.id || !this.deviceById(body.id)) throw failure('INVALID_DEVICE');
        await this.revoke(body.id);
      } else if (body.action !== 'list') throw failure('INVALID_ACTION');
      if (!authorized()) throw failure('PAIR_REQUIRED',401);
      const devices = this.status().devices.filter(d => this.deviceById(d.id)).map(d => ({
        ...d, current:d.id === device.id,
      }));
      this.json(res, 200, { ...this.linuxSettings.snapshot(), devices });
      return;
    }
    if (url.pathname === '/api/task') {
      if (!this.tasks) throw failure('METHOD_NOT_ALLOWED');
      if (['trigger','resend'].includes(body.action)) {
        if (body.confirmed !== true || typeof body.taskId !== 'string') throw failure('INVALID_TASK_ACTION');
        const result = body.action === 'resend'
          ? await this.tasks.resend(body.taskId, body.runs, body.dueAt)
          : await this.tasks.manualRun(body.taskId, body.runs, body.dueAt);
        if (result.delivered === false) throw failure('DELIVERY_FAILED',409);
        if (!result.ok) throw failure('TASK_CHANGED',409);
      } else if (body.action === 'channel') {
        if (body.confirmed !== true || typeof body.taskId !== 'string' || typeof body.destination !== 'string') throw failure('INVALID_TASK_ACTION');
        const options = await this.tasks.deliveryOptions();
        const option = options.find(o => destinationId(o) === body.destination);
        if (!option) throw failure('INVALID_CHANNEL', 409);
        await this.tasks.setChannel(body.taskId, option.channelId, option.chatKey, { pendingReminderOnly: true });
      } else if (body.action === 'bind') await this.tasks.bindDevice(body.taskId, device.id);
      else if (body.action === 'decide') await this.tasks.decision(body.decision, device.id);
      else if (body.action === 'cancel') await this.tasks.cancel(body.taskId);
      else if (body.action === 'refresh') await this.tasks.refreshApproval(body.taskId);
      else if (body.action === 'retry_environment') await this.tasks.retryEnvironment(body.taskId);
      else throw failure('INVALID_TASK_ACTION');
      this.json(res, 200, { ok: true }); return;
    }
    if (url.pathname === '/api/permissions') {
      if (this.headless || this.localSpaces) throw failure('HOST_UNSUPPORTED',400);
      if (!['list', 'revoke'].includes(body.action) || (body.action === 'revoke' && !/^[a-f0-9]{64}$/.test(body.id || ''))) throw failure('INVALID_PERMISSION_ACTION');
      const context = this.newContext(device, null, resolveLocale(body.locale));
      try {
        const value = await this.context.run(context, () => this.host('operationTrust', { action: body.action, id: body.id }));
        if (!this.deviceById(device.id)) throw failure('REMOTE_AUTH_EXPIRED');
        this.json(res, 200, { items: value });
      } finally { this.cancelContext(context); }
      return;
    }
    if (url.pathname === '/api/abilities') {
      if (this.linuxSettings && body.action === 'set' && /^(mcp|skill)(:|s?$)/.test(body.abilityId)) throw failure('METHOD_NOT_ALLOWED', 403);
      if (!this.abilities || !['list', 'set'].includes(body.action)) throw failure('METHOD_NOT_ALLOWED');
      try { this.json(res, 200, await this.abilities({ action: body.action, abilityId: body.abilityId, enabled: body.enabled, revision: body.revision, confirmImpact: body.confirmImpact })); }
      catch (error) { throw failure(/^ABILITY_[A-Z_]+$/.test(error.message) ? error.message : 'REQUEST_FAILED', 409); }
      return;
    }
    if (url.pathname === '/api/approval') {
      const entry = this.approvals.get(body.id);
      if (!entry || entry.deviceId !== device.id || entry.expires <= this.clock() || !this.contexts.has(entry.context)) throw failure('APPROVAL_EXPIRED', 409);
      if (body.approved !== true && body.approved !== false) throw failure('INVALID_DECISION');
      if (body.trust === true && !entry.canTrust) throw failure('INVALID_TRUST');
      if (body.approved && entry.windows.length && !entry.windows.some(w => w.windowId === body.windowId)) throw failure('INVALID_WINDOW');
      entry.finish({ approved: body.approved, windowId: body.windowId, ...(body.approved === true && body.trust === true ? { trust: true } : {}) }); this.json(res, 200, { ok: true }); return;
    }
    if (url.pathname === '/api/stop') {
      const op = [...this.operations.values()].find(o => o.deviceId === device.id && o.runId === body.runId && !o.ended);
      if (!op) throw failure('RUN_NOT_ACTIVE', 409);
      this.cancelContext(op.context); this.dispatch({ method: 'abort', requestId: op.runId }); this.json(res, 200, { ok: true }); return;
    }
    if (url.pathname === '/api/query') {
      if (body.method === 'remote_settings' || body.method === 'list_spaces') {
        this.json(res, 200, await this.dispatch({ method: body.method }, true)); return;
      }
      if (body.method === 'space_resource' && typeof body.spaceId === 'string') {
        const {spaceId, url, domain, imageOnly, embed} = body;
        let resource;
        try { resource = await this.dispatch({method:'space_resource',spaceId,url,domain,imageOnly,embed},true); }
        catch { throw failure('SPACE_NETWORK_DENIED',403); }
        if (!this.deviceById(device.id)) throw failure('REMOTE_AUTH_EXPIRED',401);
        this.json(res,200,resource); return;
      }
      if (body.method === 'space_bundle' && typeof body.spaceId === 'string') {
        let bundle;
        try { bundle = await this.dispatch({ method: 'space_bundle', spaceId: body.spaceId }, true); }
        catch { throw failure('SPACE_UNAVAILABLE', 404); }
        const { storageKeys, taskIds, ...page } = bundle;
        if (taskIds) page.taskIds = taskIds;
        if (!this.headless && !this.localSpaces && storageKeys?.length) {
          const context = this.newContext(device, null, resolveLocale(body.locale));
          try {
            const pairs = await this.context.run(context, async () => this.host('remoteSpaceStorage',
              { spaceId:body.spaceId, keys:storageKeys })).catch(() => null);
            page.storage = Array.isArray(pairs) ? pairs.filter(pair => Array.isArray(pair) &&
              storageKeys.includes(pair[0]) && typeof pair[1] === 'string') : null;
            if (this.desktopSpaces && page.storage && Buffer.byteLength(JSON.stringify(page.storage)) <= 160*1024) {
              page.storageRevision = storageVersion(storageKeys,page.storage);
            }
          } finally { this.cancelContext(context); }
        }
        if (!this.deviceById(device.id)) throw failure('REMOTE_AUTH_EXPIRED', 401);
        this.json(res, 200, page); return;
      }
      if (body.method === 'preview_space' && typeof body.spaceId === 'string') {
        try {
          const page = await this.dispatch({ method: 'preview_space', spaceId: body.spaceId }, true);
          const context = this.newContext(device, null, resolveLocale(body.locale));
          try {
            const image = !this.headless && await this.context.run(context, async () => this.host('remoteSpaceSnapshot', { spaceId: body.spaceId })).catch(() => null);
            if (typeof image === 'string') page.snapshot = image;
          } finally { this.cancelContext(context); }
          if (!this.deviceById(device.id)) throw failure('REMOTE_AUTH_EXPIRED');
          this.json(res, 200, page);
        }
        catch { throw failure('SPACE_UNAVAILABLE', 404); }
        return;
      }
      if (body.method === 'touch_space' && typeof body.spaceId === 'string') {
        // Record the fingerprint after viewing, or the has-update badge never clears on the phone.
        const result = await this.dispatch({ method: 'touch_space', spaceId: body.spaceId }, true);
        if (!result?.ok) throw failure('SPACE_UNAVAILABLE', 404);
        this.json(res, 200, { ok: true }); return;
      }
      if (body.method === 'search_sessions' && typeof body.query === 'string') {
        const result = await withLocale(body.locale, () => this.dispatch({
          method: 'search_sessions', query: body.query.slice(0, 200),
        }, true));
        this.json(res, 200, result); return;
      }
      if (body.method === 'edit_session') {
        const { action, sessionId } = body;
        if (typeof sessionId !== 'string' || !/^[\w-]{1,128}$/.test(sessionId)) throw failure('SESSION_NOT_FOUND');
        const request = { method: 'edit_session', action, sessionId };
        if (action === 'rename' && typeof body.title === 'string' && body.title.trim()) request.title = body.title;
        else if (action === 'pin' && typeof body.pinned === 'boolean') request.pinned = body.pinned;
        else if (action === 'read' && typeof body.revision === 'string') request.revision = body.revision;
        else if (action === 'project' && [body.root, body.brief, body.icon].every(v => typeof v === 'string')) {
          Object.assign(request, { root: body.root, brief: body.brief, icon: body.icon });
        } else if (action === 'restore') {
          const undo = this.undo.get(device.id);
          if (undo?.id !== sessionId || undo.until < this.clock()) throw failure('SESSION_NOT_FOUND');
        } else if (!['delete', 'clear_project'].includes(action)) throw failure('METHOD_NOT_ALLOWED');
        let result;
        try { result = await this.dispatch(request, true); }
        catch (e) {
          throw failure(['SESSION_BUSY', 'SESSION_ACTIVE', 'SESSION_NOT_FOUND', 'PROJECT_ROOT_INVALID',
            'DEFAULT_SESSION_PROTECTED', 'DEFAULT_SESSION_NOT_PROJECT'].includes(e.message) ? e.message : 'REQUEST_FAILED', 409);
        }
        if (action === 'delete' && result.ok) this.undo.set(device.id, { id: sessionId, until: this.clock() + 60000 });
        if (action === 'restore' && result.ok) this.undo.delete(device.id);
        this.json(res, 200, result); return;
      }
      if (body.method === 'new_session') {
        const { id } = await withLocale(body.locale, () => this.dispatch({ method: 'new_session' }, true));
        this.json(res, 200, { id }); return;
      }
      if (body.method === 'list_memories') {
        let result;
        try { result = await this.dispatch({ method: 'list_memories', query: String(body.query || '').slice(0, 500) }, true); }
        catch { throw failure('MEMORY_UNAVAILABLE'); }
        if (!Array.isArray(result?.items)) throw failure('MEMORY_UNAVAILABLE');
        this.json(res, 200, { items: result.items.map(({ id, text, scope, pinned, revision, updatedAt }) => ({ id, text, scope, pinned, revision, updatedAt })) }); return;
      }
      if (body.method === 'memory_source' || body.method === 'edit_memory') {
        const { method, memoryId, revision, action } = body;
        if (typeof memoryId !== 'string' || !memoryId || !Number.isSafeInteger(revision)) throw failure('INVALID_MEMORY');
        const request = { method, memoryId, revision };
        if (method === 'edit_memory') {
          if (body.confirmed !== true) throw failure('INVALID_MEMORY');
          if (action === 'update' && typeof body.text === 'string' && typeof body.scope === 'string') {
            Object.assign(request, { action, text: body.text, scope: body.scope });
          } else if (action === 'pin' && typeof body.pinned === 'boolean') Object.assign(request, { action, pinned: body.pinned });
          else if (action === 'forget') request.action = action;
          else throw failure('INVALID_MEMORY');
        }
        try {
          const result = await this.dispatch(request, true);
          this.json(res, 200, method === 'memory_source' ? {
            available: result.available, text: result.text, createdAt: result.createdAt,
          } : { ok: true });
        } catch (e) { throw failure(e.message === 'MEMORY_CHANGED' ? 'MEMORY_CHANGED' : 'MEMORY_UNAVAILABLE', 409); }
        return;
      }
      if (body.method === 'list_tasks') {
        if (!this.tasks) throw failure('METHOD_NOT_ALLOWED');
        const offset = body.offset ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0) throw failure('INVALID_TASK_PAGE');
        const page = this.tasks.listTasks({ offset, limit: 100 });
        const options = await withLocale(body.locale, async () => this.tasks.deliveryOptions?.() ?? []).catch(() => []);
        this.json(res, 200, { total: page.total, nextOffset: page.nextOffset ?? null,
          options: options.map(o => ({ id: destinationId(o), label: o.label })),
          items: page.tasks.map(({ id, title, text, kind, dueAt, status, repeatMinutes, target, result,
            resultTruncated, lastRunStatus, nextAttemptAt, attempts, runs, deliveryStatus, history, canTrigger, canResend }) => ({
            history, canTrigger, canResend,
            id, title, text, kind, dueAt, status, repeatMinutes, result, resultTruncated, lastRunStatus,
            nextAttemptAt, attempts, runs, deliveryStatus, destination: destinationId(target || {}), channel: target?.channelId || 'local',
          })) });
        return;
      }
      if (!['list_sessions', 'open_session'].includes(body.method) || (body.method === 'open_session' && typeof body.sessionId !== 'string')) throw failure('METHOD_NOT_ALLOWED');
      if (body.before !== undefined && (!Number.isSafeInteger(body.before) || body.before < 0)) throw failure('INVALID_HISTORY_CURSOR');
      // Fetch this page only. The backend used to project the whole session and cut 60 —
      // the Mac paid 78MB each time. The window is passed down to the reader now.
      const window = { limit: PAGE };
      if (typeof body.anchor === 'string' && body.before === undefined) window.anchor = body.anchor.slice(0, 128);
      if (body.before !== undefined) window.before = body.before;
      const value = await withLocale(body.locale, () => this.dispatch({ method: body.method, sessionId: body.sessionId, activate: false, ...window }, true));
      if (body.method === 'open_session') {
        const total = Number.isSafeInteger(value.total) ? value.total : value.messages.length;
        const end = value.windowEnd ?? (body.before === undefined ? total : Math.min(body.before, total));
        const nextBefore = end - value.messages.length;
        // No base64 in message JSON: tell the page which message/index holds an image and
        // let /api/image fetch the bytes. Without it the page could never draw received images.
        const visibleReasoning = this.showReasoning();
        const messages = value.messages.map(({ reasoning, ...message }) => {
          if (visibleReasoning && reasoning) message.reasoning = reasoning;
          const blocks = Array.isArray(message?.content) ? message.content : [];
          if (!blocks.some(block => block && block.type === 'image')) return message;
          const images = [];
          const content = blocks.map((block, index) => {
            if (!block || block.type !== 'image') return block;
            images.push({ index });
            // Bytes come from /api/image on demand; base64 in every history row would
            // blow a page up to several MB.
            return { type: 'image', mimeType: block.mimeType, redacted: true };
          });
          return { ...message, content, images };
        });
        this.json(res, 200, { ...value, messages, total, nextBefore: nextBefore > 0 ? nextBefore : null });
      } else this.json(res, 200, value);
      return;
    }
    if (url.pathname === '/api/send' || url.pathname === '/api/folder') {
      if (typeof body.requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(body.requestId)) throw failure('INVALID_REQUEST_ID');
      const pictures = url.pathname === '/api/send' ? inboundAttachments(body.attachments) : [];
      if ((this.headless || this.localSpaces) && url.pathname === '/api/folder') throw failure('HOST_UNSUPPORTED', 400);
      const text = typeof body.message === 'string' ? body.message : '';
      if (url.pathname === '/api/send' && (text.length > 30000 || typeof body.sessionId !== 'string' || (!text.trim() && !pictures.length))) throw failure('INVALID_MESSAGE');
      const contextData = this.linuxSettings && body.spaceContext;
      if (contextData && Buffer.byteLength(JSON.stringify(contextData)) > 8192) throw failure('INVALID_MESSAGE');
      // Images are part of the message: same text with different images is two requests, not a replay.
      const fingerprint = hash(JSON.stringify([url.pathname, body.sessionId, text, body.path, ...(contextData ? [contextData] : []),
        pictures.map(file => file.mime.startsWith('image/') && !file.id
          ? hash(file.bytesBase64).toString('hex') : [file.id, file.name, file.mime, hash(file.bytesBase64).toString('hex')]),
        ...(body.mode || body.steer ? [body.mode, body.steer, body.targetRunId] : [])])).toString('hex');
      let spaceContext;
      if (contextData) {
        const item = await this.linuxSettings.spaces.target(contextData.spaceId, () => !!this.deviceById(device.id))
          .catch(() => null);
        if (item) spaceContext = { spaceId:item.id, title:item.title, state:contextData.state };
        if (!this.deviceById(device.id)) throw failure('REMOTE_AUTH_EXPIRED', 401);
      }
      const key = `${device.id}:${body.requestId}`, known = this.operations.get(key) || this.linuxSettings?.receipts?.get(key);
      if (known) { await this.admissions.get(key); if (known.fingerprint !== fingerprint) throw failure('REQUEST_ID_CONFLICT', 409); this.json(res, 200, { runId: known.runId, duplicate: true }); return; }
      const live = [...this.operations.values()].find(o => !o.ended);
      if (url.pathname === '/api/send' && body.steer === true) {
        if (pictures.length) throw failure('PUPU_BUSY_ATTACHMENT', 409);
        if (body.mode || !live || live.deviceId !== device.id || live.runId !== body.targetRunId ||
            live.sessionId !== body.sessionId) throw failure('STEER_REJECTED', 409);
        // A lost response and a retry must not add the same instruction twice.
        if (!this.steering.has(live)) this.steering.set(live, new Map());
        const requests = this.steering.get(live);
        let entry = requests.get(key);
        if (entry && entry.fingerprint !== fingerprint) throw failure('REQUEST_ID_CONFLICT', 409);
        if (!entry) {
          if (requests.size >= 500) throw failure('STEER_REJECTED', 409);
          const result = this.context.run(live.context, () => this.dispatch({
            method: 'remote_steer', locale: resolveLocale(body.locale), targetRunId: live.runId,
            message: text, sessionId: body.sessionId,
          }));
          entry = { fingerprint, result };
          requests.set(key, entry);
        }
        const ack = await entry.result;
        if (!ack?.accepted || ack.targetRunId !== live.runId) throw failure('STEER_REJECTED', 409);
        this.json(res, 202, { runId: live.runId, steered: true }); return;
      }
      if (live || !this.available()) {
        throw failure(!live ? 'PUPU_UNAVAILABLE' : pictures.length ? 'PUPU_BUSY_ATTACHMENT' : 'PUPU_BUSY_TURN', 409);
      }
      for (const [oldKey, op] of this.operations) if (op.ended && !this.deviceById(op.deviceId)) this.operations.delete(oldKey);
      if (this.operations.size >= 256) this.linuxSettings?.receipts?.compact(this);
      if (this.operations.size >= 500) throw failure('REPAIR_DEVICE_SESSION', 429);
      const runId = `remote_${randomBytes(16).toString('hex')}`;
      // Images without text still count as a message.
      if (url.pathname === '/api/folder' && (typeof body.path !== 'string' || !absoluteHostPath(body.path) || body.path.length > 4096)) throw failure('ABSOLUTE_MAC_PATH_REQUIRED');
      const context = this.newContext(device, runId, resolveLocale(body.locale));
      this.operations.set(key, { deviceId: device.id, fingerprint, runId, context, startedAt: this.clock(), sessionId: url.pathname === '/api/send' ? body.sessionId : null, ended: false });
      const admission = this.persist(); this.admissions.set(key, admission);
      try { await admission; } catch { this.operations.delete(key); this.cancelContext(context); throw failure('ADMISSION_NOT_SAVED', 503); } finally { this.admissions.delete(key); }
      // The phone offers Plan and Triple-think too: the same sentence in another mode.
      const mode = body.mode === 'plan' ? 'plan' : body.mode === 'think' ? 'think' : null;
      const request = url.pathname === '/api/send' ? { method: 'remote_send', ...(spaceContext && { spaceContext }), locale: resolveLocale(body.locale), id: runId, message: text, sessionId: body.sessionId, ...(mode === 'plan' ? { plan: true } : {}), ...(mode === 'think' ? { think: 3 } : {}), ...(pictures.length ? { attachments: pictures } : {}) } : { method: 'remote_folder', locale: resolveLocale(body.locale), id: runId, path: body.path };
      this.context.run(context, () => this.dispatch(request));
      this.json(res, 202, { runId }); return;
    }
    throw failure('NOT_FOUND', 404);
  }
}
