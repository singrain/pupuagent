import { randomUUID } from 'node:crypto';
import { WecomBot } from './wecom-aibot.mjs';
import { ChannelRegistry, maskSecret } from './registry.mjs';
import { tr } from '../localization.mjs';

/// Max pending chat messages per conversation; beyond that, refuse clearly instead of queueing for an hour.
export const MAX_QUEUE = 5;
export const STREAM_THROTTLE_MS = 700;
export const SEEN_LIMIT = 500;
export const APPROVAL_TIMEOUT_MS = 300_000;
const channelName = id => id === 'weixin' ? tr('微信') : id === 'wecom' ? tr('企业微信') : tr('飞书');
const CHUNK_BYTES = 18_000;

/// Chat channels cannot show dialogs, only text. Besides digits, the common yes/no words
/// count — whole matches only, so "never mind me" is not approval.
export function parseChoice(text, size) {
  const raw = String(text || '').trim().toLowerCase().replace(/[。！!，,.]/g, '');
  if (/^[0-9]+$/.test(raw)) {
    const value = Number(raw);
    return value >= 1 && value <= size ? value - 1 : null;
  }
  if (['允许', '同意', '好', '可以', '是', 'y', 'yes', 'ok'].includes(raw)) return 0;
  if (['拒绝', '不行', '不要', '否', 'n', 'no'].includes(raw)) return size - 1;
  return null;
}

/// WeCom counts text in UTF-8 bytes; slicing chars would cut Hanzi — slice bytes.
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
  /// runTurn is injected by the host; the gateway does not depend on the engine, so channel messages, scheduled tasks and remote chat share one execution/approval path.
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
    // The turn waiting for the user to reply a digit — one per conversation at a time.
    this.answer = null;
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
      configs.push({ channelId, label: channelName(channelId),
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

  /// Really handshake before connecting: a wrong secret errors at once instead of "saved but silent".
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

  /// Restore saved connections on start; failures only log and never block startup.
  async start() {
    const config = await this.registry.channel('wecom');
    const secret = await this.registry.secret('wecom');
    if (!config?.botId || !secret || config.enabled !== true) return { started: [] };
    try { await this.connect('wecom', { botId: config.botId, secret }); return { started: ['wecom'] }; }
    catch (error) { this.logger(`wecom auto-connect failed: ${error?.message || error}`); return { started: [], error: error?.message || String(error) }; }
  }

  async stopAll() { for (const channelId of [...this.connections.keys()]) await this.stop(channelId); }

  /// Push a message to an existing channel conversation (for scheduled reminders).
  ///
  /// chatKey looks like `single:DengYuXing` or `group:xxx` — the value captured from
  /// the callback on bind (group chatid, or the sender's userid). For single chat the
  /// chatid is the userid (push docs path/101837), not "no target".
  ///
  /// When it cannot be pushed, say so: no connection, no binding, platform refusal —
  /// each returns a reason instead of pretending it was sent.
  async sendToChat({ channelId, chatKey, content }) {
    const live = this.connections.get(channelId);
    if (!live?.bot) return { ok: false, reason: 'CHANNEL_OFFLINE' };
    const binding = await this.registry.binding(channelId, chatKey);
    if (!binding) return { ok: false, reason: 'NO_BINDING' };
    const [chatType, target] = String(chatKey).split(':');
    const chatId = chatType === 'group' ? target : binding.userId;
    if (!chatId) return { ok: false, reason: chatType === 'group' ? 'NO_CHAT_ID' : 'NO_USER_ID' };
    if (live.chatKey && (live.chatKey !== chatKey || live.owner !== chatId || !live.ready)) return {ok:false, reason:'NO_BINDING'};
    const send = live.chatKey && live.bot.sendConfirmed ? live.bot.sendConfirmed : live.bot.sendActive;
    const sent = await send.call(live.bot, {
      chatId,
      chatType: chatType === 'group' ? 'group' : 'single',
      content,
    });
    return sent ? { ok: true } : { ok: false, reason: 'SEND_FAILED' };
  }

  /// One bot allows one long connection: same chatKey messages serialise, or two turns write one session.
  async handleMessage(channelId, message, bot = this.connections.get(channelId)?.bot) {
    if (!bot) return;
    if (message.unsupported) {
      bot.replyStream(message.reqId, randomUUID(), message.missingTranscript
        ? tr('这条语音没有收到转写文字，请再说一次或发文字。')
        : channelId === 'weixin' ? '暂时读不了这种微信消息，请发送文字、图片或文档。'
        : tr('现在只能读文字，图片和文件还看不了。'), true);
      return;
    }
    if (!message.text && !message.loadAttachments) return;
    if (!this.remember(`${channelId}:${message.chatKey}:${message.messageId}`)) return;
    const queueKey = `${channelId}:${message.chatKey}`;
    // While waiting for an answer, the next message is the answer, not a new turn:
    // otherwise it queues as a new message and the waiting request times out.
    if (!message.loadAttachments && this.answer && this.answer.queueKey === queueKey) {
      const choice = parseChoice(message.text, this.answer.size);
      if (choice === null) {
        bot.replyStream(message.reqId, randomUUID(), tr('没看懂，回复 1 到 {0} 之间的数字就行。', [String(this.answer.size)]), true);
        return;
      }
      bot.replyStream(message.reqId, randomUUID(), tr('收到，继续。'), true);
      this.answer.resolve(choice);
      return;
    }
    const depth = this.depth.get(queueKey) || 0;
    if (depth >= MAX_QUEUE) { bot.replyStream(message.reqId, randomUUID(), tr('前面还有几条没处理完，这条先不接了。'), true); return; }
    this.depth.set(queueKey, depth + 1);
    const previous = this.queues.get(queueKey) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => this._run(channelId, message, bot))
      .finally(() => { const left = (this.depth.get(queueKey) || 1) - 1; if (left <= 0) this.depth.delete(queueKey); else this.depth.set(queueKey, left); });
    this.queues.set(queueKey, next);
    await next;
  }

  // Different channels can deliver their first messages in the same tick.
  // Serialize only index/binding changes, never hold this while waiting for a reply.
  _index(operation) {
    const next = (this.indexWrite || Promise.resolve()).then(operation);
    this.indexWrite = next.catch(() => {});
    return next;
  }

  async _session(channelId, message) {
    const binding = await this.registry.binding(channelId, message.chatKey);
    if (binding) {
      const target = await this.history.target(binding.sessionId).catch(() => null);
      if (target) return { session: target, binding };
    }
    const name = message.chatType === 'group' ? `群 ${String(message.chatId || '').slice(-6)}` : (message.userId || '对话');
    const title = `${channelName(channelId)} · ${name}`;
    const session = await this.history.createDetached({ title, source: { channelId, chatKey: message.chatKey, label: channelName(channelId) } });
    const record = await this.registry.bind({ channelId, chatKey: message.chatKey, sessionId: session.id, title, userId: message.userId });
    this.emit({ channel: channelId, session: { id: session.id, title }, created: true });
    return { session, binding: record };
  }

  /// Ask a choice question in chat: the answer is the next digit the user sends; returns
  /// the option index, or -1 on timeout. Written into the streaming message, so it reads as one conversation rather than two unrelated pushes.
  async _ask(queueKey, { title, detail, options, timeoutMs = APPROVAL_TIMEOUT_MS }, flush) {
    if (this.answer) throw new Error('CHANNEL_APPROVAL_BUSY');
    const lines = [title, '', detail, '', ...options.map((label, index) => `${index + 1}. ${label}`), '',
      tr('回复数字选择，{0} 分钟内没回复按拒绝处理。', [String(Math.round(timeoutMs / 60000))])];
    flush(lines.filter(line => line !== '').join('\n\n'), false);
    return await new Promise(resolve => {
      const timer = setTimeout(() => { if (this.answer?.queueKey === queueKey) this.answer = null; resolve(-1); }, timeoutMs);
      this.answer = { queueKey, size: options.length,
        resolve: value => { clearTimeout(timer); if (this.answer?.queueKey === queueKey) this.answer = null; resolve(value); } };
    });
  }

  async _run(channelId, message, bot) {
    if (bot.current && !bot.current()) return;
    const { session } = await this._index(() => this._session(channelId, message));
    if (bot.current && !bot.current()) return;
    const streamId = randomUUID();
    const queueKey = `${channelId}:${message.chatKey}`;
    let streamed = '', lastSent = 0, closed = false;
    const flush = (content, finish) => { if (closed) return; bot.replyStream(message.reqId, streamId, content, finish); if (finish) closed = true; };
    try {
      const attachments = await message.loadAttachments?.();
      const isCurrent = () => !bot.current || bot.current();
      if (!isCurrent()) return;
      const result = await this.runTurn({ session, text: message.text, attachments, isCurrent,
        channel: { channelId, chatKey: message.chatKey, userId: message.userId, chatType: message.chatType },
        ask: question => this._ask(queueKey, question, bot.sendText
          ? text => void bot.sendText(text, message.reqId) : flush),
        onDelta: text => {
          // Streaming only shows motion; the full text lands at the end, so half-sentences don't overwrite.
          const now = Date.now();
          if (bot.sendText || text.length > CHUNK_BYTES || now - lastSent < STREAM_THROTTLE_MS) return;
          lastSent = now; streamed = text;
          flush(text, false);
        } });
      const answer = typeof result === 'string' ? result : result?.text || '';
      if (bot.sendText) {
        await bot.sendText(answer || tr('（这一轮没有文字回复）'), message.reqId);
        closed = true;
      }
      const chunks = closed ? [] : splitReply(answer || tr('（这一轮没有文字回复）'));
      for (let index = 0; index < chunks.length; index += 1) {
        flush(chunks[index], index === chunks.length - 1);
        if (index < chunks.length - 1) await new Promise(done => setTimeout(done, 120));
      }
      await this._index(() => this.registry.touch({ channelId, chatKey: message.chatKey }));
    } catch (error) {
      if (message.loadAttachments) {
        if (bot.current && !bot.current()) return;
        const reason = {
          ATTACHMENT_TOO_LARGE:'附件太大了。一次最多 5 个，单个 10 MB，合计 20 MB，纯文本每个 256 KB。',
          ATTACHMENT_INVALID:'附件内容为空、已损坏或与文件格式不符，请检查后重发。',
          MEDIA_TYPE:'暂时读不了这种格式。请发 JPG、PNG、GIF、WebP、PDF、DOCX、XLSX 或文本文件。',
          MEDIA_DOWNLOAD:'微信附件下载失败或已过期，请重新发送。',
          MEDIA_DECRYPT:'微信附件解密失败，请重新发送原图或原文件。',
        }[error?.message];
        if (typeof reason === 'string') return flush(reason, true);
        if (/image_url|image input|vision|multimodal|support.{0,30}image|image.{0,30}support|不支持.{0,10}图/i.test(error.message))
          return flush('当前模型未能接收图片，请换用支持图片的模型后重发。', true);
        return flush('附件处理没有完成，请稍后重新发送。', true);
      }
      this.logger(`channel turn error: ${error?.message || error}`);
      flush(tr('这次没做完，稍后再发一次试试。'), true);
    } finally {
      // The turn ended without an answer (cancelled, error, timeout): release the waiting prompt, or the next sentence reads as the answer.
      if (this.answer?.queueKey === queueKey) this.answer.resolve(-1);
    }
  }
}
