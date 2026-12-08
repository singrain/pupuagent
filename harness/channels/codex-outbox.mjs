import { jsonToolResult } from '../tool-result.mjs';
import { mkdir, readFile, readdir, writeFile, link, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Type } from '@earendil-works/pi-ai';
import { writeJson } from '../store.mjs';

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
  async deliveryStatus(id) {
    const request = await this.read(this.path(id)), route = await this.route();
    if (request.id !== id || request.threadId !== route.threadId || request.sessionId !== route.sessionId || request.sender !== 'Pupu') throw new Error('THREAD_NOT_BOUND');
    const result = { id, status: request.status, sender: 'Pupu' };
    if (request.status === 'received') return result;
    try {
      const state = await this.read(join(this.directory, 'requests', '.delivery', `${id}.json`));
      if (state.id === id && state.threadId === route.threadId && state.sessionId === route.sessionId
        && ['waiting-receiver', 'waiting-state', 'waiting-turn', 'delivered', 'needs-review'].includes(state.status)) {
        result.delivery = { status: state.status, at: state.at, retryable: state.retryable === true };
      }
    } catch { /* A missing diagnostic cannot change the receipt's actual state. */ }
    result.note = result.delivery?.status === 'waiting-receiver'
      ? 'Codex 原会话接收端不可用，通知桥将重新连接；消息仍保留，不要改用新会话重复发送。'
      : result.delivery?.status === 'delivered' ? '已投递，等待 Codex 确认收到。'
      : result.delivery?.status === 'needs-review' ? '投递结果不确定，保留原消息，不自动重发，请核对原会话。'
      : '消息尚未确认收到；请保留原 request_id，勿新建会话重复发送。';
    return result;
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
      return this.deliveryStatus(id);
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
      execute: async (_id, args) => jsonToolResult(await this.enqueue(sessionId, args, context)) },
    { name: 'codex_delivery_status', label: '查看 Codex 通知投递状态',
      description: '只读查询 notify_codex 的 request_id：区分排队、接收端不可用、等待空闲、已投递未读、结果不确定和已收到。不发送、不重发、不创建会话。接收端不可用时保留原通知等待恢复，不通过新会话重复派发。received 只表示收到，不代表验收。',
      parameters: Type.Object({ request_id: Type.String({ minLength: 1, maxLength: 100 }) }),
      execute: async (_id, args) => jsonToolResult(await this.deliveryStatus(args.request_id)) }];
  }
}
