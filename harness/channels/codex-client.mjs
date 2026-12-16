import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { access, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';

export async function codexExecutable(preferred) {
  // Prefer ChatGPT.app's built-in Codex: updated with the app, fullest model list.
  // brew's may be many versions behind — unknown models look like model not found.
  const home = homedir();
  const dirs = [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS',
    '/Applications/Codex.app/Contents/MacOS',
    ...(process.env.PATH || '').split(delimiter).filter(Boolean),
    join(home, '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  // Keep searching after an explicit path: a manual path may go stale
  // and fall back to other candidates.
  const candidates = preferred ? [preferred, ...dirs.map(dir => join(dir, 'codex'))] : dirs.map(dir => join(dir, 'codex'));
  for (const path of candidates) {
    if (!isAbsolute(path)) continue;
    try { const resolved = await realpath(path); if (!(await stat(resolved)).isFile()) continue; await access(resolved, constants.X_OK); return resolved; } catch {}
  }
  throw Error('CODEX_NOT_INSTALLED：没找到 Codex。装 ChatGPT 桌面版或 Codex CLI 都行，也可以指定可执行文件的完整路径。');
}
// Official newline-delimited app-server protocol; never read/copy authentication files.
export class CodexClient extends EventEmitter {
  constructor(binary, cwd, { spawnProcess = spawn, approval = async () => false } = {}) {
    super(); this.binary = binary; this.cwd = cwd; this.spawnProcess = spawnProcess; this.approval = approval;
    this.pending = new Map(); this.sequence = 0; this.turns = new Map(); this.items = new Map(); this.turnItems = new Map();
  }
  async connect() {
    this.child = this.spawnProcess(this.binary, ['app-server', '--listen', 'stdio://'], { cwd: this.cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stderr?.on('data', () => {}); // No raw provider diagnostics or secrets in logs.
    this.child.once('error', error => this.fail(error));
    this.child.once('exit', () => this.fail(Error('CODEX_DISCONNECTED')));
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on('line', line => { void this.receive(line).catch(error => this.fail(error)); });
    await this.request('initialize', { clientInfo: { name: 'pupu', title: 'Pupu', version: '1' } });
    this.send({ method: 'initialized', params: {} }); return this;
  }
  send(message) { if (this.closed || !this.child?.stdin?.writable) throw Error('CODEX_DISCONNECTED'); this.child.stdin.write(JSON.stringify(message) + '\n'); }
  request(method, params = {}, timeout = 30000) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(Error(`CODEX_RPC_TIMEOUT:${method}`)); }, timeout);
      this.pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      try { this.send({ id, method, params }); } catch (error) { this.pending.get(id)?.reject(error); this.pending.delete(id); }
    });
  }
  async receive(line) {
    if (line.length > 16 * 1024 * 1024) throw Error('CODEX_FRAME_TOO_LARGE');
    const event = JSON.parse(line);
    if (event.id !== undefined && !event.method) {
      const pending = this.pending.get(event.id); this.pending.delete(event.id);
      if (event.error) pending?.reject(Error(`CODEX_RPC_ERROR:${event.error.code}`)); else pending?.resolve(event.result);
      return;
    }
    if (event.id !== undefined && event.method) {
      const supported = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(event.method);
      if (!supported) {
        this.send({ id: event.id, error: { code: -32601, message: 'Pupu cannot answer this interactive request; ask the user in Codex.' } });
        this.emit('needsInput', { method: event.method, threadId: event.params?.threadId }); return;
      }
      let approved = false;
      try { approved = await this.approval({ method: event.method, parameters: event.params, item: this.items.get(event.params?.itemId) }); } catch {}
      if (!this.closed) this.send({ id: event.id, result: { decision: approved ? 'accept' : 'cancel' } });
      return;
    }
    const p = event.params || {};
    if (['item/started', 'item/completed'].includes(event.method) && p.item?.id) {
      if (event.method === 'item/started' && ['fileChange', 'commandExecution'].includes(p.item.type)) {
        this.items.set(p.item.id, JSON.stringify(p.item).length > 100000 ? { previewTooLarge: true } : p.item);
      } else if (event.method === 'item/completed') this.items.delete(p.item.id);
      if (event.method === 'item/completed' && p.turnId && p.item.type === 'agentMessage' && (!p.item.phase || p.item.phase === 'final_answer')) {
        if (!this.turnItems.has(p.turnId)) this.turnItems.set(p.turnId, new Map());
        this.turnItems.get(p.turnId).set(p.item.id, p.item);
      }
    }
    if (event.method === 'turn/completed' && p.turn?.id) {
      if (!p.turn.items?.length) p.turn.items = [...(this.turnItems.get(p.turn.id)?.values() || [])];
      this.turns.set(p.turn.id, p.turn);
    }
    this.emit('event', event);
  }
  async waitTurn(threadId, turnId, signal) {
    if (this.turns.has(turnId)) return this.turns.get(turnId);
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const done = () => { this.off('event', event); this.off('failure', failure); signal?.removeEventListener('abort', abort); };
      const event = e => { if (e.method === 'turn/completed' && e.params?.threadId === threadId && e.params?.turn?.id === turnId) { done(); resolve(e.params.turn); } };
      const failure = error => { done(); reject(error); };
      const abort = () => { done(); reject(Error('CODEX_CANCELLED')); };
      this.on('event', event); this.once('failure', failure); signal?.addEventListener('abort', abort, { once: true });
    });
  }
  fail(error) { for (const p of this.pending.values()) p.reject(error); this.pending.clear(); this.emit('failure', error); }
  async close() {
    if (this.closed) return; this.closed = true; this.fail(Error('CODEX_DISCONNECTED')); this.lines?.close();
    const child = this.child;
    if (!child) return;
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) { child.stdin?.end(); child.kill?.('SIGTERM'); return; }
    // Let stdio shutdown flush persisted history before the desktop opens this thread.
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.stdin.end();
    let timer;
    try { await Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]); }
    finally { clearTimeout(timer); }
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      try { await Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, 500); })]); }
      finally { clearTimeout(timer); }
    }
  }
}
export function finalAnswer(turn) {
  return (turn?.items || []).filter(item => item.type === 'agentMessage' && (!item.phase || item.phase === 'final_answer')).map(item => item.text || '').filter(Boolean).join('\n\n');
}
