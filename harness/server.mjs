import { createInterface } from 'node:readline';
import { AppStore } from './store.mjs';
import { PiEngine } from './pi-engine.mjs';
import { Companion } from './companion.mjs';
import { CodexOutbox } from './codex-outbox.mjs';
import { FileAccess } from './files.mjs';
import { CommandAccess } from './commands.mjs';
import { Scheduler } from './scheduler.mjs';
import { SessionHistory } from './history.mjs';
import { CallbackInbox, collaborationEvent } from './callbacks.mjs';
const root = process.argv[2];
if (!root) process.exit(1);
const store = new AppStore(root); await store.init();
const engine = new PiEngine(store); await engine.init();
const companion = new Companion(store, engine);
const history = new SessionHistory(root);
const callbacks = new CallbackInbox(root, {
  resolveSession: id => history.target(id),
  deliver: async (request, session) => {
    if (!store.config || !companion.key) throw new Error('MODEL_NOT_CONFIGURED');
    if (request.mode === 'repair' && (await new CodexOutbox(root).route()).sessionId !== request.sessionId) throw new Error('REPAIR_ROUTE_MISMATCH');
    output({ activity: true });
    // A collaboration turn is started by an external process rather than by a request
    // from the app, so its phases are announced explicitly. Without these events the
    // exchange is invisible and the card keeps showing the last user-facing reply.
    output(collaborationEvent(request, 'start', request.message));
    try {
      const reply = await engine.run(store.config, companion.key, `[本机协作通知｜发送者：Codex｜回执 ${request.id}]\n${request.message}`,
        delta => output(collaborationEvent(request, 'delta', delta)), false,
        { existingSession: session, notification: true, ...(request.mode === 'repair' ? { repairWorkspace: request.workspace } : {}) });
      output(collaborationEvent(request, 'done', typeof reply === 'string' ? reply : undefined));
      return reply;
    } catch (error) {
      output(collaborationEvent(request, 'failed'));
      throw error;
    } finally { output({ activity: false }); }
  },
});
await callbacks.recover();
const output = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const hosts = new Map(); let hostSequence = 0;
function requestHost(method, args) {
  const hostId = ++hostSequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { hosts.delete(hostId); reject(new Error('文件操作响应超时。')); }, method === 'runCommand' ? 905000 : 30000);
    hosts.set(hostId, { resolve, reject, timer }); output({ hostId, method, args });
  });
}
engine.files = new FileAccess(root, requestHost);
engine.commands = new CommandAccess(engine.files, requestHost);
const scheduler = new Scheduler(root, {
  execute: async task => {
    if (!store.config || !companion.key) throw new Error('MODEL_NOT_CONFIGURED');
    return engine.run(store.config, companion.key, task.text, () => {}, false, { taskId: task.id });
  }, notify: notice => output({ notice }), onActivity: busy => output({ activity: busy }),
});
await scheduler.init(); engine.scheduler = scheduler;
let queue = Promise.resolve(), ready = false, tickQueued = false;
const cancelled = new Set();
const heartbeat = setInterval(() => output({ heartbeat: true }), 5000);
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', line => {
  let request; try { request = JSON.parse(line); } catch { return; }
  if (request.hostId) {
    const host = hosts.get(request.hostId); if (!host) return;
    clearTimeout(host.timer); hosts.delete(request.hostId);
    if (request.error) { const error = new Error(request.error); error.code = request.errorCode; host.reject(error); }
    else host.resolve(request.value);
    return;
  }
  if (request.method === 'ping') { output({ heartbeat: true }); return; }
  if (request.method === 'abort') { if (request.requestId) cancelled.add(request.requestId); void engine.abort(); return; }
  // History browsing must not wait behind a model turn or command approval.
  if (ready && (request.method === 'list_sessions' || (request.method === 'open_session' && request.activate !== true))) {
    Promise.resolve().then(() => request.method === 'list_sessions' ? history.list() : history.open(request.sessionId, false))
      .then(result => output({ id: request.id, result }))
      .catch(() => output({ id: request.id, error: '会话记录暂时无法读取，请重试。' }));
    return;
  }
  queue = queue.then(async () => {
    try {
      if (cancelled.delete(request.id)) { output({ id: request.id, result: companion.view('好，先停在这里。') }); return; }
      let result;
      if (request.method === 'init') {
        await engine.files.setRoots(request.roots || []); engine.timeZone = request.timeZone || 'Asia/Shanghai'; scheduler.timeZone = engine.timeZone;
        result = await companion.init(request.apiKey); ready = true;
      } else if (request.method === 'set_roots') {
        await engine.files.setRoots(request.roots || []); result = companion.view('文件夹已授权，现在可以让我操作里面的文件啦。');
      } else if (request.method === 'ack_notice') { await scheduler.ack(request.noticeId); result = {}; }
      else if (request.method === 'list_sessions') result = await history.list();
      else if (request.method === 'open_session') result = await history.open(request.sessionId, request.activate === true);
      else if (request.method === 'delete_session') result = await history.remove(request.sessionId);
      else if (request.method === 'restore_session') result = await history.restore(request.sessionId);
      else if (request.method === 'new_session') result = await history.create();
      else result = await companion.send(request.message, delta => output({ id: request.id, delta }), { onMessage: text => output({ id: request.id, assistantMessage: text }) });
      cancelled.delete(request.id);
      output({ id: request.id, result });
      if (request.method === 'init') for (const notice of scheduler.events) output({ notice });
    } catch { output({ id: request.id, error: 'Pupu 暂时没能完成这次请求，请重试。' }); }
  });
});
const timer = setInterval(() => {
  if (!ready || tickQueued) return;
  tickQueued = true;
  queue = queue.then(async () => { await scheduler.runDue(); await callbacks.runNext(); }).catch(() => {}).finally(() => { tickQueued = false; });
}, 1000);
input.on('close', async () => { clearInterval(timer); clearInterval(heartbeat); await engine.abort(); process.exit(0); });
