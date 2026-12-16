// Only the private Unix socket can issue pairing codes or revoke every login.
import { createConnection, createServer } from 'node:net';
import { lstat, mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

const root = resolve(process.env.PUPU_DATA_DIR || join(homedir(), '.local/share/pupu'));
const socketPath = join(root, 'control.sock');
const actions = ['status', 'pair', 'admin', 'revoke-all'];
const unsupported = new Set(['desktop', 'codex', 'mcp', 'skills']);

// Web credentials have one source of truth. Never put the key in profile
// history, the remote device database, or the JSON backup rotation.
const secretPath = join(root, 'linux-model.json');
function credentials({model, baseUrl, key}, local) {
  if (typeof model !== 'string' || !model.trim() || model.length > 256 || /[\r\n]/.test(model)) throw Error('PUPU_MODEL_REQUIRED');
  if (typeof key !== 'string' || !key.trim() || key.length > 8192 || /[\r\n]/.test(key.trim())) throw Error('PUPU_API_KEY_REQUIRED');
  let endpoint;
  try { endpoint = new URL(baseUrl); } catch { throw Error('PUPU_BASE_URL_INVALID'); }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol === 'https:' || local && endpoint.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname))) throw Error('PUPU_BASE_URL_INVALID');
  return { model:{ provider:'pupu-custom', model:model.trim(), baseUrl:endpoint.href.replace(/\/+$/, '') }, key:key.trim() };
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

  const local = env.PUPU_ALLOW_LOCAL_MODEL === '1';
  let saved = null;
  if (!managed) {
    try { saved = JSON.parse(await readFile(secretPath, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw Error('PUPU_MODEL_FILE_INVALID'); }
  }
  const initial = managed ? credentials(input, true) : saved ? credentials(saved, local) : {model:null, key:''};
  return {
    root, bind, port, unsupported, timeZone, managed, ...initial,
    origin: env.PUPU_PUBLIC_URL || '',
    async configure(body, probe, authorized) {
      if (managed) throw Error('MODEL_MANAGED');
      const candidate = credentials(body, local);
      try { await probe(candidate.model, candidate.key); }
      catch { throw Error('MODEL_CHECK_FAILED'); }
      const tmp = secretPath + '.tmp';
      try {
        await writeFile(tmp, JSON.stringify({ ...candidate.model, key:candidate.key }), {mode:0o600});
        if (!authorized()) throw Error('PAIR_REQUIRED');
        await rename(tmp, secretPath);
      } finally { await unlink(tmp).catch(() => {}); }
      Object.assign(this, candidate);
    },
    async host(method, args) {
      if (method === 'remoteDocumentText') {
        const { extractDocument } = await import('./store/linux-documents.mjs');
        return extractDocument(args);
      }
      if (method === 'remoteSpaceStorage' || method === 'remoteSpaceSnapshot') return null;
      throw Error('HOST_UNSUPPORTED');
    },
    async serve(remote, channels) {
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
            connection.end(JSON.stringify({ ready:true, configured:!!this.model, localURL, publicURL, devices:devices.length,
              channels:Object.fromEntries(channels.state().map(({id, status}) => [id, status])) }));
          } catch { connection.end('CONTROL_FAILED'); }
        });
      });
      control.listen(socketPath);
      await once(control, 'listening');
      console.log('Pupu ready ' + remote.status().localURL);
      return () => { control.close(); lock.close(); };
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
