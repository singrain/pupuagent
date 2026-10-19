import net from 'node:net';
import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

// Adapter for the installed desktop's versioned, same-user IPC. No daemon/thread creation.
export class DesktopIPC extends EventEmitter {
  constructor(path, { timeout = 15000 } = {}) {
    super(); this.path = path; this.timeout = timeout; this.clientId = 'initializing-client';
    this.pending = new Map(); this.buffer = Buffer.alloc(0);
  }
  async connect() {
    for (const path of [dirname(this.path), this.path]) {
      const info = await lstat(path);
      if (info.uid !== process.getuid() || (info.mode & 0o022) || info.isSymbolicLink()) throw Error('UNSAFE_IPC_PATH');
      if (path === this.path && !info.isSocket()) throw Error('NOT_IPC_SOCKET');
    }
    this.socket = net.connect(this.path);
    this.socket.on('data', chunk => {
      try {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (this.buffer.length >= 4) {
          const size = this.buffer.readUInt32LE(0);
          if (size > 16 * 1024 * 1024) throw Error('IPC_FRAME_TOO_LARGE');
          if (this.buffer.length < size + 4) break;
          const message = JSON.parse(this.buffer.subarray(4, size + 4));
          this.buffer = this.buffer.subarray(size + 4);
          if (message.type === 'response') this.pending.get(message.requestId)?.resolve(message);
          else if (message.type === 'broadcast') { this.updateState(message); this.emit('broadcast', message); }
          else if (message.type === 'client-discovery-request') this.send({ type: 'client-discovery-response', requestId: message.requestId, response: { canHandle: false } });
        }
      } catch (error) { this.socket.destroy(error); }
    });
    this.socket.on('error', error => { this.lastError = error; });
    this.socket.on('close', () => {
      for (const pending of this.pending.values()) pending.reject(this.lastError ?? Error('IPC_DISCONNECTED'));
      this.emit('disconnect');
    });
    await new Promise((resolve, reject) => { this.socket.once('connect', resolve); this.socket.once('error', reject); });
    try {
      const response = await this.request('initialize', { clientType: 'pupu-callback' }, 0);
      if (response.resultType !== 'success' || !response.result?.clientId) throw Error('IPC_INITIALIZE_REJECTED');
      this.clientId = response.result.clientId; return this;
    } catch (error) { this.close(); throw error; }
  }
  send(message) {
    const data = Buffer.from(JSON.stringify(message)), header = Buffer.alloc(4);
    header.writeUInt32LE(data.length); this.socket.write(Buffer.concat([header, data]));
  }
  request(method, params, version, targetClientId) {
    return new Promise((resolve, reject) => {
      const requestId = randomUUID();
      const finish = fn => value => { clearTimeout(timer); this.pending.delete(requestId); fn(value); };
      const timer = setTimeout(() => finish(reject)(Error(`IPC_TIMEOUT:${method}`)), this.timeout);
      this.pending.set(requestId, { resolve: finish(resolve), reject: finish(reject) });
      try { this.send({ type: 'request', requestId, sourceClientId: this.clientId, method, version, params, targetClientId }); }
      catch (error) { finish(reject)(error); }
    });
  }
  async owner(threadId) {
    const response = await this.request('thread-owner-discovery', { hostId: 'local', conversationId: threadId }, 1);
    if (response.resultType !== 'success' || !response.handledByClientId) throw Error('CURRENT_DESKTOP_THREAD_UNAVAILABLE');
    if (response.result?.supportsUntrustedAppInput !== true) throw Error('DESKTOP_OWNER_UNSUPPORTED_INPUT');
    return response.handledByClientId;
  }
  follow(threadId, owner) {
    this.threadId = threadId; this.ownerId = owner; this.runtime = null; this.revision = null;
    this.send({ type: 'broadcast', sourceClientId: this.clientId, version: 1,
      method: 'thread-stream-following-changed', params: { hostId: 'local', conversationId: threadId, following: true }, targetClientIds: [owner] });
  }
  updateState(message) {
    if (message.method !== 'thread-stream-state-changed' || message.sourceClientId !== this.ownerId
      || message.params?.conversationId !== this.threadId || message.params?.hostId !== 'local' || message.version !== 11) return;
    const change = message.params.change;
    if (change?.type === 'snapshot') {
      this.runtime = structuredClone(change.conversationState?.threadRuntimeStatus ?? null); this.revision = change.revision;
    } else if (change?.type === 'patches' && change.baseRevision === this.revision) {
      for (const patch of change.patches ?? []) {
        const path = patch.path;
        if (!Array.isArray(path)) { this.runtime = null; break; }
        if (path.length === 0) { this.runtime = patch.op === 'remove' ? null : structuredClone(patch.value?.threadRuntimeStatus ?? null); continue; }
        if (path[0] !== 'threadRuntimeStatus') continue;
        if (path.length === 1) this.runtime = patch.op === 'remove' ? null : structuredClone(patch.value);
        else if (path.length === 2 && path[1] === 'type' && this.runtime) this.runtime.type = patch.op === 'remove' ? null : patch.value;
      }
      this.revision = change.revision;
    } else { this.follow(this.threadId, this.ownerId); return; }
    if (this.runtime?.type === 'idle') this.emit('idle');
  }
  async ready(threadId, owner) {
    if (this.threadId !== threadId || this.ownerId !== owner || this.revision == null) this.follow(threadId, owner);
    return this.runtime?.type === 'idle';
  }
  async deliver(threadId, owner, turnStart) {
    const response = await this.request('thread-follower-start-turn', { conversationId: threadId, turnStart }, 2, owner);
    if (response.resultType !== 'success' || response.handledByClientId !== owner) throw Error(`IPC_DELIVERY_REJECTED:${String(response.error ?? 'owner mismatch').slice(0,200)}`);
    const result = response.result?.result;
    if (!result?.turn?.id) throw Error('IPC_DELIVERY_OUTCOME_UNKNOWN');
    return { turnId: result.turn.id, admissionOutcome: result.admissionOutcome ?? 'accepted' };
  }
  close() { this.socket?.destroy(); }
}
