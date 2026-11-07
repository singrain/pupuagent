import { randomUUID } from 'node:crypto';
import { WecomBot } from './wecom-aibot.mjs';
import { ChannelRegistry, maskSecret } from './registry.mjs';
import { tr } from '../localization.mjs';

/// 一个聊天窗口里最多堆这么多条尚未处理的消息；再多就明确拒掉，而不是排出一小时的队。
export const MAX_QUEUE = 5;
export const STREAM_THROTTLE_MS = 700;
export const SEEN_LIMIT = 500;
const CHUNK_BYTES = 18_000;

/// 企业微信文本按 UTF-8 字节算长度，直接 slice 会切坏汉字，所以按字节切。
export function splitReply(text, limit = CHUNK_BYTES) {
  const chunks = [];
  let current = '';
  let bytes = 0;
  for (const char of String(text)) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > limit && current) { chunks.push(current); current = ''; bytes = 0; }
    current += char; bytes += size;
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [''];
}

export class ChannelGateway {
  /// runTurn 由宿主注入，网关不直接依赖引擎：这样渠道消息、定时任务、远程对话可以共用同一套执行与确认逻辑。
  constructor({ root, history, runTurn, onEvent = () => {}, logger = () => {}, socketFactory }) {
    this.registry = new ChannelRegistry(root);
    this.socketFactory = socketFactory;
    this.history = history;
    this.runTurn = runTurn;
    this.onEvent = onEvent;
    this.logger = logger;
    this.connections = new Map();
    this.queues = new Map();
    this.depth = new Map();
    this.seen = new Set();
    this.seenOrder = [];
  }

  emit(event) { try { this.onEvent(event); } catch { /* UI must never break a channel */ } }

  remember(messageId) {
    if (this.seen.has(messageId)) return false;
    this.seen.add(messageId); this.seenOrder.push(messageId);
    if (this.seenOrder.length > SEEN_LIMIT) { const [old] = this.seenOrder.splice(0, 1); this.seen.delete(old); }
    return true;
  }

  async state() {
    const configs = [];
    for (const channelId of ['wecom', 'feishu']) {
      const config = await this.registry.channel(channelId);
      const live = this.connections.get(channelId);
      const secret = await this.registry.secret(channelId);
      configs.push({ channelId, label: channelId === 'wecom' ? tr('企业微信') : tr('飞书'),
        configured: Boolean(config?.botId && secret), enabled: config?.enabled === true,
        botId: config?.botId || '', secret: secret ? maskSecret(secret) : '',
        supported: channelId === 'wecom',
        status: live?.bot?.status && live.bot.status !== 'idle' ? live.bot.status : (config?.enabled ? 'offline' : 'disabled'),
        lastError: live?.error || null, lastMessageAt: live?.lastMessageAt || null,
        bindings: (await this.registry.bindings()).filter(item => item.channelId === channelId).length });
    }
    return { channels: configs };
  }

  _startWecom(channelId, { botId, secret }) {
    const bot = new WecomBot({ botId, secret,
      socketFactory: this.socketFactory,
      onMessage: message => { const live = this.connections.get(channelId); if (live) live.lastMessageAt = new Date().toISOString();
        this.handleMessage(channelId, message, bot).catch(error => this.logger(`channel turn failed: ${error?.message}`)); },
      onEvent: frame => this.emit({ channel: channelId, event: frame?.body?.event?.eventtype || 'event' }),
      onStatus: status => { const live = this.connections.get(channelId); if (live) { live.status = status.status; live.delay = status.delay || null; } this.emit({ channel: channelId, status }); },
      onError: error => { const live = this.connections.get(channelId); if (live) live.error = error?.message || String(error); this.logger(`wecom: ${error?.message || error}`); } });
    this.connections.set(channelId, { bot, error: null, lastMessageAt: null, status: 'connecting' });
    return bot;
  }

  /// 连接前先真的握一次手：填错 Secret 时立刻报错，比"保存成功但永远收不到消息"好排查。
  async connect(channelId, { botId, secret } = {}) {
    if (channelId !== 'wecom') throw new Error('CHANNEL_UNSUPPORTED');
    const stored = await this.registry.channel(channelId);
    const storedSecret = await this.registry.secret(channelId);
    const id = String(botId || stored?.botId || '').trim();
    const key = String(secret || storedSecret || '').trim();
    if (!id || !key) throw new Error('CHANNEL_CREDENTIALS_MISSING');
    await this.stop(channelId);
    const bot = this._startWecom(channelId, { botId: id, secret: key });
    try { await bot.connect(); }
    catch (error) {
      this.connections.delete(channelId);
      bot.close();
      throw error;
    }
    await this.registry.save(channelId, { botId: id, secret: key, enabled: true });
    return this.state();
  }

  async stop(channelId) {
    const live = this.connections.get(channelId);
    if (!live) return;
    live.bot.close();
    this.connections.delete(channelId);
  }

  async disconnect(channelId, { forget = false } = {}) {
    await this.stop(channelId);
    if (forget) await this.registry.clear(channelId);
    else await this.registry.setEnabled(channelId, false);
    return this.state();
  }

  /// 启动时按已保存的配置恢复连接；失败只记录，不阻塞应用启动。
  async start() {
    const config = await this.registry.channel('wecom');
    const secret = await this.registry.secret('wecom');
    if (!config?.botId || !secret || config.enabled !== true) return { started: [] };
    try { await this.connect('wecom', { botId: config.botId, secret }); return { started: ['wecom'] }; }
    catch (error) { this.logger(`wecom auto-connect failed: ${error?.message || error}`); return { started: [], error: error?.message || String(error) }; }
  }

  async stopAll() { for (const channelId of [...this.connections.keys()]) await this.stop(channelId); }

  /// 一台机器人只允许一条长连接，所以同一 chatKey 的消息必须串行；并发会让两轮写进同一条会话。
  async handleMessage(channelId, message, bot = this.connections.get(channelId)?.bot) {
    if (!bot) return;
    if (message.unsupported) {
      bot.replyStream(message.reqId, randomUUID(), tr('现在只能读文字，图片和文件还看不了。'), true);
      return;
    }
    if (!message.text) return;
    if (!this.remember(`${channelId}:${message.messageId}`)) return;
    const queueKey = `${channelId}:${message.chatKey}`;
    const depth = this.depth.get(queueKey) || 0;
    if (depth >= MAX_QUEUE) { bot.replyStream(message.reqId, randomUUID(), tr('前面还有几条没处理完，这条先不接了。'), true); return; }
    this.depth.set(queueKey, depth + 1);
    const previous = this.queues.get(queueKey) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => this._run(channelId, message, bot))
      .finally(() => { const left = (this.depth.get(queueKey) || 1) - 1; if (left <= 0) this.depth.delete(queueKey); else this.depth.set(queueKey, left); });
    this.queues.set(queueKey, next);
    await next;
  }

  async _session(channelId, message) {
    const binding = await this.registry.binding(channelId, message.chatKey);
    if (binding) {
      const target = await this.history.target(binding.sessionId).catch(() => null);
      if (target) return { session: target, binding };
    }
    const name = message.chatType === 'group' ? `群 ${String(message.chatId || '').slice(-6)}` : (message.userId || '对话');
    const title = `${channelId === 'wecom' ? tr('企业微信') : tr('飞书')} · ${name}`;
    const session = await this.history.createDetached({ title, source: { channelId, chatKey: message.chatKey, label: channelId === 'wecom' ? tr('企业微信') : tr('飞书') } });
    const record = await this.registry.bind({ channelId, chatKey: message.chatKey, sessionId: session.id, title, userId: message.userId });
    this.emit({ channel: channelId, session: { id: session.id, title }, created: true });
    return { session, binding: record };
  }

  async _run(channelId, message, bot) {
    const { session } = await this._session(channelId, message);
    const streamId = randomUUID();
    let streamed = '', lastSent = 0, closed = false;
    const flush = (content, finish) => { if (closed) return; bot.replyStream(message.reqId, streamId, content, finish); if (finish) closed = true; };
    try {
      const result = await this.runTurn({ session, text: message.text,
        channel: { channelId, chatKey: message.chatKey, userId: message.userId, chatType: message.chatType },
        onDelta: text => {
          // 流式只做"看得见在动"，真正的成文在结束时一次性补齐，避免半句话反复覆盖。
          const now = Date.now();
          if (text.length > CHUNK_BYTES || now - lastSent < STREAM_THROTTLE_MS) return;
          lastSent = now; streamed = text;
          flush(text, false);
        } });
      const answer = typeof result === 'string' ? result : result?.text || '';
      const chunks = splitReply(answer || tr('（这一轮没有文字回复）'));
      for (let index = 0; index < chunks.length; index += 1) {
        flush(chunks[index], index === chunks.length - 1);
        if (index < chunks.length - 1) await new Promise(done => setTimeout(done, 120));
      }
      await this.registry.touch({ channelId, chatKey: message.chatKey });
    } catch (error) {
      this.logger(`channel turn error: ${error?.message || error}`);
      flush(tr('这次没做完，稍后再发一次试试。'), true);
    }
  }
}
