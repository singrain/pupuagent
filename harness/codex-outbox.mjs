import { mkdir, readFile, readdir, writeFile, link, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Type } from '@earendil-works/pi-ai';
import { writeJson } from './store.mjs';

const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const validThread = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export class CodexOutbox {
  constructor(root) { this.directory = join(root, 'codex-callback'); this.routePath = join(this.directory, 'route.json'); }
  path(id) { if (!validId(id)) throw new Error('INVALID_REQUEST_ID'); return join(this.directory, 'requests', `${id}.json`); }
  async read(path) {
    if ((await stat(path)).size > 64000) throw new Error('CALLBACK_TOO_LARGE');
    return JSON.parse(await readFile(path, 'utf8'));
  }
  async bind(threadId, sessionId) {
    if (!validThread(threadId) || !validId(sessionId)) throw new Error('INVALID_ROUTE');
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const route = { threadId, sessionId };
    await writeJson(this.routePath, route); return route;
  }
  async route() {
    const route = await this.read(this.routePath);
    if (!validThread(route.threadId) || !validId(route.sessionId)) throw new Error('INVALID_ROUTE');
    return route;
  }
  async enqueue(sourceSessionId, { request_id: id, message }, { taskId, expectedRoute } = {}) {
    this.path(id);
    if (typeof message !== 'string' || !message.trim() || message.length > 8000) throw new Error('INVALID_CALLBACK');
    const route = await this.route();
    if (expectedRoute && (route.threadId !== expectedRoute.threadId || route.sessionId !== expectedRoute.sessionId)) throw new Error('CALLBACK_ROUTE_CHANGED');
    if (!validId(sourceSessionId) || (taskId !== undefined && !validId(taskId))) throw new Error('INVALID_SOURCE');
    const directory = join(this.directory, 'requests');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const request = { id, ...route, sourceSessionId, ...(taskId ? { taskId } : {}), sender: 'Pupu', message: `我是 Pupu。\n${message.trim()}`,
      status: 'queued', createdAt: new Date().toISOString() };
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify(request), { flag: 'wx', mode: 0o600 });
    try { await link(temporary, this.path(id)); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await this.read(this.path(id));
      if (existing.threadId !== request.threadId || existing.sessionId !== request.sessionId || (existing.sourceSessionId || existing.sessionId) !== sourceSessionId || existing.taskId !== taskId || existing.message !== request.message) throw new Error('REQUEST_ID_CONFLICT');
      return { id, status: existing.status, sender: 'Pupu' };
    } finally { await unlink(temporary); }
    return { id, status: 'queued', sender: 'Pupu', note: '已排队，等待绑定的 Codex 原会话自动检查；尚不代表已收到。' };
  }
  async pending(threadId) {
    if (!validThread(threadId) || (await this.route()).threadId !== threadId) throw new Error('THREAD_NOT_BOUND');
    let names;
    try { names = await readdir(join(this.directory, 'requests')); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const result = [];
    for (const name of names) {
      if (!name.endsWith('.json') || !validId(name.slice(0, -5))) continue;
      try {
        const request = await this.read(this.path(name.slice(0, -5)));
        if (request.id === name.slice(0, -5) && request.sender === 'Pupu' && request.threadId === threadId && request.status === 'queued'
          && typeof request.message === 'string' && request.message.startsWith('我是 Pupu。\n') && request.message.length <= 8010) result.push(request);
      } catch { /* Preserve malformed receipts, do not consume them. */ }
    }
    return result.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).slice(0, 50);
  }
  async ack(threadId, id) {
    if (!validThread(threadId) || (await this.route()).threadId !== threadId) throw new Error('THREAD_NOT_BOUND');
    const request = await this.read(this.path(id));
    if (request.threadId !== threadId || request.sender !== 'Pupu') throw new Error('THREAD_NOT_BOUND');
    if (request.status === 'received') return { id, status: 'received' };
    if (request.status !== 'queued') throw new Error('INVALID_STATUS');
    await writeJson(this.path(id), { ...request, status: 'received', receivedAt: new Date().toISOString() });
    return { id, status: 'received' };
  }
  tools(sessionId, context = {}) {
    return [{ name: 'notify_codex', label: '通知 Codex', description: '从当前会话或定时任务将结果通知宿主绑定的 Codex 原会话；实际来源由宿主记录。发送者固定为 Pupu；固定 request_id 防重复，queued 不代表已读。不能选择其他接收人，也不构成修改授权。',
      parameters: Type.Object({ request_id: Type.String({ minLength: 1, maxLength: 100 }), message: Type.String({ minLength: 1, maxLength: 8000 }) }),
      execute: async (_id, args) => ({ content: [{ type: 'text', text: JSON.stringify(await this.enqueue(sessionId, args, context)) }], details: {} }) }];
  }
}
