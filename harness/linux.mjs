// Only the private Unix socket can issue pairing codes or revoke every login.
import { createConnection, createServer } from 'node:net';
import { lstat, mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { modelEndpoint, modelErrorCode } from './api-style.mjs';
import { discoverModels } from './model-list.mjs';
import { createDiagnostics } from './linux-diagnostics.mjs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

const root = resolve(process.env.PUPU_DATA_DIR || join(homedir(), '.local/share/pupu'));
const socketPath = join(root, 'control.sock');
const actions = ['status', 'pair', 'admin', 'revoke-all'];
// The legacy installers allow local processes. Linux uses the owner-confirmed extension tools.
const unsupported = new Set(['desktop', 'codex', 'live', 'mcp', 'skills']);

// Web credentials have one source of truth. Never put the key in profile
// history, the remote device database, or the JSON backup rotation.
const secretPath = join(root, 'linux-model.json');
function credentials({model, baseUrl, key, api}, local, legacy = false) {
  if (typeof model !== 'string' || !model.trim() || model.length > 256 || /[\r\n]/.test(model)) throw Error('PUPU_MODEL_REQUIRED');
  if (typeof key !== 'string' || !key.trim() || key.length > 8192 || /[\r\n]/.test(key.trim())) throw Error('PUPU_API_KEY_REQUIRED');
  const endpoint = modelEndpoint({ baseUrl, api }, { local, legacy });
  return { model:{ provider:'pupu-custom', model:model.trim(), ...endpoint }, key:key.trim() };
}

export async function createLinuxHost() {
  process.umask(0o077);
  const env = process.env;
  const managed = !!(env.PUPU_MODEL || env.PUPU_BASE_URL || env.PUPU_API_KEY_FILE || env.PUPU_API_KEY);
  if (env.PUPU_API_KEY_FILE && env.PUPU_API_KEY) throw Error('PUPU_KEY_CONFLICT');
  const input = { model:env.PUPU_MODEL, baseUrl:env.PUPU_BASE_URL,
    key:env.PUPU_API_KEY_FILE ? await readFile(env.PUPU_API_KEY_FILE, 'utf8') : env.PUPU_API_KEY };
  delete env.PUPU_API_KEY;
  const bind = env.PUPU_BIND || '127.0.0.1';
  if (!['127.0.0.1', '0.0.0.0'].includes(bind)) throw Error('PUPU_BIND_INVALID');
  const port = Number(env.PUPU_REMOTE_PORT ?? 39431);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('PUPU_REMOTE_PORT_INVALID');
  const timeZone = env.PUPU_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
  new Intl.DateTimeFormat('en', { timeZone });
  await mkdir(root, { recursive:true, mode:0o700 });
  const dir = await lstat(root);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077)) throw Error('PUPU_DATA_DIR_NEEDS_PRIVATE_OWNER_0700');
  if (Buffer.byteLength(socketPath) > 103) throw Error('PUPU_DATA_DIR_TOO_LONG');

  // Hold an OS-backed lock for the entire process, even across container PID namespaces.
  const { DatabaseSync } = await import('node:sqlite');
  const lock = new DatabaseSync(join(root, 'instance.sqlite'));
  try { lock.exec('BEGIN EXCLUSIVE'); } catch { throw Error('PUPU_DATA_DIR_BUSY'); }
  const old = await lstat(socketPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (old?.isSocket()) await unlink(socketPath);

  const { LinuxReceipts } = await import('./store/linux-receipts.mjs');
  const receipts = new LinuxReceipts(root);
  const local = env.PUPU_ALLOW_LOCAL_MODEL === '1';
  let saved = null;
  if (!managed) {
    try { saved = JSON.parse(await readFile(secretPath, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw Error('PUPU_MODEL_FILE_INVALID'); }
  }
  // The first entry stays readable by single-model installations after rollback.
  const rows = managed ? [input] : saved ? [saved, ...(saved.others || [])] : [];
  let profiles = rows.map(row => ({
    ...credentials(row, managed || local, true),
    id: !managed && typeof row.id === 'string' ? row.id : randomUUID(),
  }));
  const flatten = ({model,key,id}) => ({...model,key,id});
  let helperProfileId = profiles.some(p => p.id === saved?.helperProfileId) ? saved.helperProfileId : '';
  const revision = () => [helperProfileId,...profiles.map(item => item.id)].join('.');
  return {
    root, bind, port, receipts, unsupported, timeZone, managed,
    diagnostics:createDiagnostics(root,timeZone),
    get model() { return profiles[0]?.model || null; },
    get key() { return profiles[0]?.key || ''; },
    origin: env.PUPU_PUBLIC_URL || '',
    helperProfile() {
      const item = profiles.find(p => p.id === helperProfileId);
      return item && item !== profiles[0] ? {config:item.model,key:item.key} : null;
    },
    snapshot() {
      return { configured:!!this.model, managed, model:this.model?.model || '',
        baseUrl:this.model?.baseUrl || '', revision:revision(), helperProfileId,
        profiles:profiles.map(({model,id},i)=>({...model,id,current:i===0})) };
    },
    async discover({ baseUrl, api, key }) {
      if (managed) throw Error('MODEL_MANAGED');
      return discoverModels({ baseUrl, api, key }, { local });
    },
    async configure(body, probe, authorized) {
      const {action,id} = body;
      if (managed && !(action === 'test' && id)) throw Error('MODEL_MANAGED');
      if (!authorized()) throw Error('ADMIN_REQUIRED');
      if (body.revision !== undefined && body.revision !== revision()) throw Error('MODEL_CHANGED');
      const stored = profiles.find(item => item.id === id);
      if ((id || ['switch','remove'].includes(action)) && !stored) throw Error('MODEL_CHANGED');
      if (action === 'remove' && profiles[0] === stored) throw Error('MODEL_CURRENT');
      let next;
      if (action === 'helper') {
        if (!profiles.length || typeof id !== 'string') throw Error('MODEL_CHANGED');
        next = profiles;
      } else if (action === 'remove') next = profiles.filter(item => item !== stored);
      else {
        // A saved key is only usable with its original URL and model.
        const candidate = stored || {...credentials(body,local),id:randomUUID()};
        const remaining = profiles.filter(item => item.model.baseUrl !== candidate.model.baseUrl ||
          item.model.model !== candidate.model.model);
        if (action !== 'test' && remaining.length >= 20) throw Error('MODEL_LIMIT');
        try { await probe(candidate.model,candidate.key); }
        catch (error) { throw Error(modelErrorCode(error)); }
        if (!authorized()) throw Error('ADMIN_REQUIRED');
        if (action === 'test') return;
        next = [candidate,...remaining];
      }
      const tmp = secretPath + '.' + randomUUID() + '.tmp';
      try {
        const [active,...others] = next.map(flatten);
        const wanted = action === 'helper' ? id : helperProfileId;
        const selected = next.some(p => p.id === wanted) ? wanted : '';
        await writeFile(tmp, JSON.stringify({...active,others,helperProfileId:selected}), {flag:'wx',mode:0o600});
        if (!authorized()) throw Error('ADMIN_REQUIRED');
        await rename(tmp,secretPath);
        profiles = next;
        helperProfileId = selected;
      } finally { await unlink(tmp).catch(() => {}); }
    },
    async host(method, args) {
      if (method === 'remoteSpaceStorage' || method === 'remoteSpaceSnapshot') return null;
      throw Error('HOST_UNSUPPORTED');
    },
    async serve(remote, channels, busy = () => false) {
      const control = createServer({ allowHalfOpen:true }, connection => {
        connection.on('error', () => {});
        connection.setTimeout(3000, () => connection.destroy());
        let action = '';
        connection.on('data', chunk => {
          action += chunk;
          if (action.length > 32) connection.destroy();
        });
        connection.on('end', async () => {
          try {
            if (!actions.includes(action)) return connection.end('INVALID_ACTION');
            if (['pair','admin'].includes(action)) return connection.end(remote.pairing(action === 'admin').code);
            if (action === 'revoke-all') {
              remote.code = null;
              await remote.revoke();
            }
            const { localURL, publicURL, devices } = remote.status();
            connection.end(JSON.stringify({ ready:true, busy:busy(), timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone, configured:!!this.model, localURL, publicURL, devices:devices.length,
              channels:Object.fromEntries(channels.state().map(({id, status}) => [id, status])) }));
          } catch { connection.end('CONTROL_FAILED'); }
        });
      });
      control.listen(socketPath);
      await once(control, 'listening');
      console.log('Pupu ready ' + remote.status().localURL);
      return () => { control.close(); receipts.close(); lock.close(); };
    },
  };
}

if (import.meta.main) {
  const action = process.argv[2] || 'status';
  if (!actions.includes(action)) {
    console.error('Usage: node linux.mjs [status|pair|admin|revoke-all]');
    process.exitCode = 1;
  } else {
    const client = createConnection(socketPath);
    client.setTimeout(5000, () => client.destroy(Error('TIMEOUT')));
    client.end(action);
    try {
      let result = '';
      for await (const chunk of client) result += chunk;
      if (['pair','admin'].includes(action) ? !/^\d{12}$/.test(result) : !JSON.parse(result).ready) throw Error('NOT_READY');
      console.log(result);
    } catch {
      console.error('Pupu control unavailable');
      process.exitCode = 1;
    }
  }
}
