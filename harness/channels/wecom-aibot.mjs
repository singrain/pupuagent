import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

// WeCom smart-bot long connection (docs developer.work.weixin.qq.com/document/path/101463):
// plain JSON text frames, no per-message crypto. After connecting send aibot_subscribe
// (bot_id + secret), keep alive with ping, and reply with the callback's req_id.
export const WECOM_WS_URL = 'wss://openws.work.weixin.qq.com';
export const HEARTBEAT_MS = 30_000;
/// The platform caps a single streamed reply; split into several messages, never truncate visible text.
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
    // Proactive push is one-shot markdown, not stream — the server rejects stream there.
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

/// Group chats key by chatid, single chats by sender: one person in group and DM is two sessions.
export const chatKeyOf = body => {
  const chatType = body?.chattype === 'group' ? 'group' : 'single';
  const key = chatType === 'group' ? body?.chatid : body?.from?.userid;
  return key ? `${chatType}:${key}` : null;
};

/// Hand up only who said what where; platform frames stay inside this module.
export function incomingMessage(frame) {
  if (frame?.cmd !== 'aibot_msg_callback' || !frame.body) return null;
  const body = frame.body;
  const chatKey = chatKeyOf(body);
  if (!chatKey || !frame.reqId) return null;
  // Group messages carry an @bot prefix marker: strip it before handing to the model.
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
        // The subscribe ack is the one response to await; its arrival releases connect().
        this.waiters.set(reqId, { resolve: () => {}, reject: error => finish(error) });
        this._send(subscribeFrame(this.botId, this.secret, reqId));
      });
      socket.on?.('message', raw => {
        if (this.socket !== socket) return;
        const frame = parseFrame(raw);
        if (!frame) return;
        this.silentBeats = 0;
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
    // The subscribe ack proves the connection and is the one response awaited.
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
      // A half-open socket may never emit close. Only the active owner may redial.
      if (this.current?.() && this.silentBeats >= 3) {
        this.close();
        this.closedByUser = false;
        this._scheduleReconnect();
        return;
      }
      this.silentBeats = (this.silentBeats || 0) + 1;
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

  /// Replies must echo the callback's req_id or WeCom ignores them.
  replyStream(reqId, streamId, content, finish) {
    return this._send(streamReplyFrame(reqId, streamId, content.slice(-MAX_REPLY_BYTES), finish));
  }

  /// Proactive push for group and single chats: group uses the callback's chatid,
  /// single uses the sender's userid as chatid with chat_type = 1 (else 93006 invalid chatid).
  /// Platform limit: the user must have messaged the bot first; otherwise errcode 846607
  ///
  /// whose errmsg says rate limit — retrying never works, so report the real cause.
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
