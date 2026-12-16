import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

// 企业微信智能机器人 · 长连接（官方文档 developer.work.weixin.qq.com/document/path/101463）
// 纯 JSON 文本帧，无消息级加解密：连接后发 aibot_subscribe（bot_id + secret），
// 之后靠 ping 保活，收到 aibot_msg_callback 后必须用回调里的 req_id 回复。
export const WECOM_WS_URL = 'wss://openws.work.weixin.qq.com';
export const HEARTBEAT_MS = 30_000;
/// 官方限制单条流式消息正文与回复体量；超过就分条发，不能截断用户可见内容。
export const MAX_REPLY_BYTES = 20_000;
export const RECONNECT_CEILING_MS = 30_000;

export const newReqId = prefix => `${prefix}-${randomUUID()}`;

export const subscribeFrame = (botId, secret, reqId) =>
  ({ cmd: 'aibot_subscribe', headers: { req_id: reqId }, body: { bot_id: botId, secret } });
export const pingFrame = reqId => ({ cmd: 'ping', headers: { req_id: reqId } });
export const streamReplyFrame = (reqId, streamId, content, finish) =>
  ({ cmd: 'aibot_respond_msg', headers: { req_id: reqId }, body: { msgtype: 'stream', stream: { id: streamId, finish, content } } });
export const activeSendFrame = (reqId, { chatId, chatType, content }) =>
  ({ cmd: 'aibot_send_msg', headers: { req_id: reqId },
    // 主动推送不是 stream，就是一次性的 markdown。
    // 沿用 stream 会在服务端被当成非法内容类型拒掉。
    body: { chatid: chatId, chat_type: chatType === 'group' ? 2 : 1,
      msgtype: 'markdown', markdown: { content } } });

export function parseFrame(raw) {
  const text = typeof raw === 'string' ? raw : raw?.toString?.('utf8') ?? '';
  if (!text.trim()) return null;
  let value;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  return { cmd: typeof value.cmd === 'string' ? value.cmd : null,
    reqId: value.headers?.req_id ? String(value.headers.req_id) : null,
    body: value.body && typeof value.body === 'object' ? value.body : null,
    errcode: Number.isFinite(value.errcode) ? value.errcode : null,
    errmsg: typeof value.errmsg === 'string' ? value.errmsg : null };
}

const textOf = body => {
  if (!body) return '';
  if (body.msgtype === 'text') return String(body.text?.content ?? '');
  if (body.msgtype === 'mixed') {
    return (body.mixed?.msg_item || []).map(item => item?.msgtype === 'text' ? String(item.text?.content ?? '') : '').filter(Boolean).join('\n');
  }
  return '';
};

/// 群聊按 chatid 归并，单聊按发送人归并：这样同一个人在群里和私聊是两条独立会话。
export const chatKeyOf = body => {
  const chatType = body?.chattype === 'group' ? 'group' : 'single';
  const key = chatType === 'group' ? body?.chatid : body?.from?.userid;
  return key ? `${chatType}:${key}` : null;
};

/// 只把「谁在哪个会话说了什么」交给上层，平台帧细节不出这个模块。
export function incomingMessage(frame) {
  if (frame?.cmd !== 'aibot_msg_callback' || !frame.body) return null;
  const body = frame.body;
  const chatKey = chatKeyOf(body);
  if (!chatKey || !frame.reqId) return null;
  // 群聊里 @机器人 的文本带前缀标记，去掉后再交给模型。
  const text = textOf(body).replace(/^\s*@\S+\s*/, '').trim();
  return { messageId: String(body.msgid ?? frame.reqId), reqId: frame.reqId, chatKey,
    chatType: body.chattype === 'group' ? 'group' : 'single',
    chatId: body.chatid ? String(body.chatid) : null,
    userId: String(body.from?.userid ?? ''), msgtype: String(body.msgtype ?? ''),
    text, unsupported: !text && ['image', 'voice', 'video', 'file'].includes(body.msgtype) };
}

export class WecomBot {
  constructor({ botId, secret, url = WECOM_WS_URL, socketFactory, onMessage = () => {}, onEvent = () => {},
    onStatus = () => {}, onError = () => {}, heartbeatMs = HEARTBEAT_MS, reconnectCeilingMs = RECONNECT_CEILING_MS,
    subscribeTimeoutMs = 12_000 }) {
    Object.assign(this, { botId, secret, url, onMessage, onEvent, onStatus, onError, heartbeatMs, reconnectCeilingMs, subscribeTimeoutMs });
    this.socketFactory = socketFactory || (address => new WebSocket(address));
    this.status = 'idle';
    this.attempt = 0;
    this.closedByUser = false;
    this.socket = null;
    this.heartbeat = null;
    this.retry = null;
    this.waiters = new Map();
  }

  setStatus(status, detail = {}) {
    this.status = status;
    this.onStatus({ status, ...detail });
  }

  connect() {
    this.closedByUser = false;
    this._clearRetry();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        error ? reject(error) : resolve({ ok: true });
      };
      const timer = setTimeout(() => { finish(new Error('WECOM_SUBSCRIBE_TIMEOUT')); this.close(); }, this.subscribeTimeoutMs);
      timer.unref?.();
      this.setStatus('connecting');
      let socket;
      try { socket = this.socketFactory(this.url); }
      catch (error) { finish(error); return; }
      this.socket = socket;
      socket.on?.('open', () => {
        if (this.socket !== socket) return;
        const reqId = newReqId('subscribe');
        // 订阅回执是唯一需要同步等一下的响应；登记后 ack 到达时才能解除 connect() 的挂起。
        this.waiters.set(reqId, { resolve: () => {}, reject: error => finish(error) });
        this._send(subscribeFrame(this.botId, this.secret, reqId));
      });
      socket.on?.('message', raw => {
        if (this.socket !== socket) return;
        const frame = parseFrame(raw);
        if (!frame) return;
        this._handle(frame, finish);
      });
      socket.on?.('error', error => {
        if (this.socket !== socket) return;
        this.onError(error);
        finish(error instanceof Error ? error : new Error('WECOM_SOCKET_ERROR'));
      });
      socket.on?.('close', () => {
        if (this.socket !== socket) return;
        this.socket = null;
        this._stopHeartbeat();
        if (!settled) { finish(new Error('WECOM_CLOSED')); }
        this.setStatus('disconnected');
        if (!this.closedByUser) this._scheduleReconnect();
      });
    });
  }

  _handle(frame, finish) {
    if (frame.cmd === 'aibot_msg_callback') {
      const message = incomingMessage(frame);
      if (message) { this.attempt = 0; this.onMessage(message); }
      return;
    }
    if (frame.cmd === 'aibot_event_callback') { this.onEvent(frame); return; }
    // 订阅回执既是连接可用的证据，也是唯一需要同步等待的响应。
    if (frame.reqId && !frame.cmd) {
      const waiter = this.waiters.get(frame.reqId);
      if (waiter) {
        this.waiters.delete(frame.reqId);
        if (waiter.delivery) { waiter.delivery(frame.errcode === 0); return; }
        if (frame.errcode === 0) {
          this.attempt = 0;
          this.setStatus('online');
          this._startHeartbeat();
          waiter.resolve({ ok: true });
        } else {
          waiter.reject(new Error(`WECOM_SUBSCRIBE_FAILED ${frame.errcode} ${frame.errmsg || ''}`.trim()));
        }
        finish?.(frame.errcode === 0 ? null : new Error(`WECOM_SUBSCRIBE_FAILED ${frame.errcode}`));
        return;
      }
      if (frame.errcode) this.onError(new Error(`WECOM_${frame.errcode}: ${frame.errmsg || ''}`.trim()));
    }
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this.heartbeat = setInterval(() => {
      if (!this.socket || this.status !== 'online') return;
      this._send(pingFrame(newReqId('ping')));
    }, this.heartbeatMs);
    this.heartbeat.unref?.();
  }

  _stopHeartbeat() { if (this.heartbeat) { clearInterval(this.heartbeat); this.heartbeat = null; } }

  _scheduleReconnect() {
    if (this.closedByUser || this.retry) return;
    const delay = Math.min(this.reconnectCeilingMs, 1000 * 2 ** Math.min(this.attempt++, 5));
    this.setStatus('reconnecting', { delay });
    this.retry = setTimeout(() => {
      this.retry = null;
      if (this.closedByUser) return;
      this.connect().catch(() => {
        // A rejected subscription can leave a socket open. Retry only while
        // the Linux binding still owns this connection.
        if (!this.current?.() || this.retry) return;
        this.close();
        this.closedByUser = false;
        this._scheduleReconnect();
      });
    }, delay);
    this.retry.unref?.();
  }

  _clearRetry() { if (this.retry) { clearTimeout(this.retry); this.retry = null; } }

  _send(value) {
    const socket = this.socket;
    if (!socket) return false;
    try { socket.send(JSON.stringify(value)); return true; }
    catch (error) { this.onError(error); return false; }
  }

  /// 回复必须透传触发回调的 req_id，否则企业微信不认这条消息。
  replyStream(reqId, streamId, content, finish) {
    return this._send(streamReplyFrame(reqId, streamId, content.slice(-MAX_REPLY_BYTES), finish));
  }

  /// 主动推送。单聊和群聊都支持，只是目标字段来源不同：
  /// 群聊用回调里的 chatid，单聊没有 chatid，用发送人的 userid 充当 chatid，
  /// 并显式写明 chat_type = 1（不写会按群聊解析，返回 93006 invalid chatid）。
  ///
  /// 另有一条平台硬限制：用户必须先在会话里给机器人发过消息，后续才能主动推。
  /// 没发过会返回 errcode 846607，而它的 errmsg 写的是“频率超限”，
  /// 极容易让人误以为是限流去重试。重试不会成功，所以这里直接报出真实原因。
  sendActive({ chatId, chatType, content }) {
    const target = chatId || '';
    if (!target) return false;
    return this._send(activeSendFrame(newReqId('send'), { chatId: target, chatType, content: content.slice(-MAX_REPLY_BYTES) }));
  }

  // For scheduled Linux deliveries, a successful socket write is not an acknowledgement.
  sendConfirmed({chatId, chatType, content}) {
    if (!chatId || this.status !== 'online' || Buffer.byteLength(content) > MAX_REPLY_BYTES) return false;
    const reqId = newReqId('send');
    return new Promise(resolve => {
      const delivery = ok => {
        clearTimeout(timer);
        this.waiters.delete(reqId);
        this.failed = !ok;
        resolve(ok);
      };
      const timer = setTimeout(() => delivery(false), 10000);
      this.waiters.set(reqId, {delivery});
      if (!this._send(activeSendFrame(reqId, {chatId, chatType, content}))) delivery(false);
    });
  }

  close() {
    for (const waiter of this.waiters.values()) {
      if (waiter.delivery) waiter.delivery(false);
      else waiter.reject(new Error('WECOM_CLOSED'));
    }
    this.waiters.clear();
    this.closedByUser = true;
    this._clearRetry();
    this._stopHeartbeat();
    const socket = this.socket;
    this.socket = null;
    try { socket?.close?.(); } catch { /* already gone */ }
    this.setStatus('idle');
  }
}
