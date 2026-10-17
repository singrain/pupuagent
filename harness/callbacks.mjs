import { mkdir, readdir, readFile, stat, link, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeJson } from './store.mjs';

const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);

// A collaboration turn is started by an external process, not by a request from the
// app, so the client has to be told about it explicitly. Without these events the
// whole exchange stays invisible and the compact card keeps showing the last reply
// the user actually saw.
export function collaborationEvent(request, phase, text) {
  if (!['start', 'delta', 'message', 'progress', 'done', 'failed'].includes(phase)) throw new Error('INVALID_COLLABORATION_PHASE');
  if (phase === 'start' && typeof text === 'string' && text.length > 8000) throw new Error('CALLBACK_TOO_LARGE');
  return { collaboration: { id: request.id, sessionId: request.sessionId, phase,
    ...(typeof text === 'string' ? { text } : {}) } };
}
export class CallbackInbox {
  constructor(root, { resolveSession, deliver } = {}) {
    this.directory = join(root, 'callbacks'); this.resolveSession = resolveSession; this.deliver = deliver;
  }
  path(id) { if (!validId(id)) throw new Error('INVALID_REQUEST_ID'); return join(this.directory, `${id}.json`); }
  async init() { await mkdir(this.directory, { recursive: true, mode: 0o700 }); }
  async status(id) {
    const path = this.path(id);
    if ((await stat(path)).size > 128000) throw new Error('CALLBACK_TOO_LARGE');
    return JSON.parse(await readFile(path, 'utf8'));
  }
  async enqueue({ id = randomUUID(), sessionId, message, mode = 'notice', workspace }) {
    if (!['notice', 'repair'].includes(mode) || (mode === 'repair' && (typeof workspace !== 'string' || !workspace.startsWith('/') || workspace.length > 4000)) || (mode === 'notice' && workspace !== undefined)) throw new Error('INVALID_CALLBACK_MODE');
    if (!validId(sessionId) || typeof message !== 'string' || !message.trim() || message.length > 8000) throw new Error('INVALID_CALLBACK');
    this.path(id);
    // Fail closed: a callback cannot create, restore or activate a session.
    await this.resolveSession(sessionId);
    await this.init();
    const request = { id, sessionId, sender: 'Codex', mode, ...(mode === 'repair' ? { workspace } : {}), message: message.trim(), status: 'queued', createdAt: new Date().toISOString() };
    const temporary = join(this.directory, `.${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify(request), { mode: 0o600, flag: 'wx' });
    try { await link(temporary, this.path(id)); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await this.status(id);
      if (existing.sessionId !== request.sessionId || existing.message !== request.message || (existing.mode || 'notice') !== mode || existing.workspace !== request.workspace) throw new Error('REQUEST_ID_CONFLICT');
      return existing;
    } finally { await unlink(temporary); }
    return request;
  }
  async requests() {
    await this.init();
    const requests = [];
    for (const name of await readdir(this.directory)) {
      if (!name.endsWith('.json') || !validId(name.slice(0, -5))) continue;
      try {
        const request = await this.status(name.slice(0, -5));
        if (request.id === name.slice(0, -5)) requests.push(request);
      } catch { /* Leave invalid files intact; never execute them. */ }
    }
    return requests.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }
  async recover() {
    // A terminated model turn may already have read files or saved text. Do not replay.
    for (const request of await this.requests()) {
      if (request.status === 'processing') await writeJson(this.path(request.id), {
        ...request, status: 'interrupted', error: '执行被中断，未自动重发。请核对原会话后决定是否另发通知。',
      });
    }
  }
  async runNext() {
    const request = (await this.requests()).find(r => r.status === 'queued');
    if (!request) return;
    if (!['notice', 'repair'].includes(request.mode || 'notice') || (request.mode === 'repair' && (typeof request.workspace !== 'string' || !request.workspace.startsWith('/'))) || request.sender !== 'Codex' || !validId(request.sessionId) || typeof request.message !== 'string' || !request.message.trim() || request.message.length > 8000) {
      await writeJson(this.path(request.id), { ...request, status: 'failed', error: 'INVALID_CALLBACK' }); return;
    }
    // Persist the claim before delivery. runNext shares the server's mutation queue.
    request.status = 'processing'; await writeJson(this.path(request.id), request);
    let response;
    try {
      const session = await this.resolveSession(request.sessionId);
      response = await this.deliver(request, session);
    } catch {
      await writeJson(this.path(request.id), { ...request, status: 'failed', error: '投递未完成，请核对原会话；不会自动重发。' });
      return;
    }
    await writeJson(this.path(request.id), { ...request, status: 'completed', completedAt: new Date().toISOString(), response });
  }
}
