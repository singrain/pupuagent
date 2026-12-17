import WebSocket from 'ws';

/// Shared base for native realtime speech providers.
///
/// Every adapter speaks PCM16 base64 audio in both directions and reports
/// transcripts/tool calls through callbacks, so Live Session never branches on
/// a vendor name. Subclasses implement protocol details in `_connect`,
/// `_handleEvent`, `sendAudio`, etc.
export class RealtimeProvider {
  constructor({
    config = {}, key = '', instructions = '', capabilities = {}, tools = [],
    onAudio = () => {}, onTranscript = () => {}, onToolCall = () => {},
    onSpeechStarted = () => {}, onState = () => {}, onError = () => {}, onClose = () => {},
    WebSocketImpl = WebSocket, connectTimeoutMs = 10000,
  } = {}) {
    this.config = config || {};
    this.key = key || '';
    this.instructions = String(instructions || '');
    this.liveCapabilities = capabilities || {};
    this.features = { ...(this.constructor.capabilities || {}), ...(this.config.realtimeCapabilities || {}) };
    this.tools = Array.isArray(tools) ? tools : [];
    this.callbacks = { onAudio, onTranscript, onToolCall, onSpeechStarted, onState, onError, onClose };
    this.WebSocketImpl = WebSocketImpl;
    this.connectTimeoutMs = connectTimeoutMs;
    this.ws = null;
    this.state = 'idle';
    this.closedByUser = false;
    this._waiters = [];
  }

  _emitAudio(data, sampleRate) {
    if (data) this.callbacks.onAudio({ data, sampleRate });
  }

  _emitTranscript(entry) { this.callbacks.onTranscript(entry || {}); }
  _emitState(state) {
    if (this.state === state) return;
    this.state = state;
    this.callbacks.onState(state);
  }

  _emitError(error) {
    const value = error instanceof Error ? error : new Error(String(error));
    this.callbacks.onError(value);
    this._rejectWaiters(value);
  }

  /// Wait for a protocol handshake event before considering the session ready.
  _waitFor(predicate, code = 'REALTIME_TIMEOUT') {
    return new Promise((resolve, reject) => {
      const entry = { predicate, resolve, reject };
      entry.timer = setTimeout(() => {
        this._waiters = this._waiters.filter(item => item !== entry);
        reject(new Error(code));
      }, this.connectTimeoutMs);
      this._waiters.push(entry);
    });
  }

  _resolveWaiters(event) {
    if (!this._waiters.length) return;
    const matched = this._waiters.filter(entry => {
      try { return entry.predicate(event); } catch { return false; }
    });
    if (!matched.length) return;
    this._waiters = this._waiters.filter(entry => !matched.includes(entry));
    for (const entry of matched) {
      clearTimeout(entry.timer);
      entry.resolve(event);
    }
  }

  _rejectWaiters(error) {
    const waiters = this._waiters;
    this._waiters = [];
    for (const entry of waiters) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  _sendJson(payload) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try { this.ws.send(JSON.stringify(payload)); return true; } catch { return false; }
  }

  _openSocket(url, headers = {}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new this.WebSocketImpl(url, { headers });
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch { /* ignored */ }
        reject(new Error('REALTIME_CONNECT_TIMEOUT'));
      }, this.connectTimeoutMs);
      const done = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve(ws);
      };
      ws.on('open', () => done(null));
      ws.on('message', data => {
        let value;
        try { value = JSON.parse(String(data)); } catch { return; }
        if (value?.type === 'error' || value?.error) {
          const message = value.error?.message || value.message || JSON.stringify(value).slice(0, 200);
          this._emitError(new Error(message));
        }
        this._resolveWaiters(value);
        try { this._handleEvent(value); } catch (error) { this._emitError(error); }
      });
      ws.on('error', error => {
        if (!settled) done(error);
        else this._emitError(error);
      });
      ws.on('close', () => {
        this.ws = null;
        this._rejectWaiters(new Error('REALTIME_CLOSED'));
        if (!this.closedByUser) {
          this._emitState('closed');
          this.callbacks.onClose({ code: 'REALTIME_CLOSED' });
        }
      });
    });
  }

  async connect() {
    if (this.ws) return;
    this.closedByUser = false;
    this._emitState('connecting');
    await this._connect();
    this._emitState('listening');
  }

  async disconnect() {
    this.closedByUser = true;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try { ws.close(); } catch { /* best effort */ }
    }
    this._emitState('closed');
  }

  sendAudio() { return false; }
  sendText() { return false; }
  sendImage() { return false; }
  updateCapabilities(capabilities, { instructions, tools } = {}) {
    this.liveCapabilities = capabilities || this.liveCapabilities;
    if (typeof instructions === 'string') this.instructions = instructions;
    if (Array.isArray(tools)) this.tools = tools;
    return true;
  }
  sendToolResult() { return false; }
  interrupt() { return this.cancelResponse(); }
  cancelResponse() { return false; }
}

/// Normalize a tool call from vendor events.
export function normalizeToolCall({ id, name, arguments: args }) {
  let parsed = {};
  if (typeof args === 'string' && args.trim()) {
    try { parsed = JSON.parse(args); } catch { parsed = { raw: args }; }
  } else if (args && typeof args === 'object') parsed = args;
  return { id: String(id || ''), name: String(name || ''), arguments: parsed };
}
