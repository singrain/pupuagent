import { randomUUID } from 'node:crypto';
import { LineParser, parseLine, describeCommand } from './commands.mjs';
import { streamLive } from './model.mjs';
import { instantCommand } from './instant.mjs';
import { assessCommand, confirmPrompt } from './safety.mjs';
import { liveSystemPrompt, buildLiveContext, voiceSystemPrompt, screenSystemPrompt, buildScreenContext, nativeSystemPrompt } from './prompt.mjs';
import { LiveActuator } from './actuator.mjs';
import { sameScene, sceneChange } from './screen.mjs';
import { normalizeCapabilities, capabilityMode, isOverlayVerb, isControlVerb, isBackgroundVerb, DEFAULT_CAPABILITIES } from './capabilities.mjs';
import { statusLabel } from './background-jobs.mjs';
import { SpeechChunker, ScreenReplyParser, stripMarkdownForSpeech } from './voice-output.mjs';
import { resolveRealtimeProvider, createRealtimeProvider } from './realtime/registry.mjs';

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason || new Error('ABORTED'));
  const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
  const onAbort = () => { cleanup(); reject(signal.reason || new Error('ABORTED')); };
  const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

const MAX_INPUT_CHARS = 2000;
const STOP_WORDS = new Set([
  'stop', 'stop it', 'stop now', 'stop that', 'cancel', 'cancel that', 'cancel it', 'abort', 'halt',
  'never mind', 'nevermind', 'freeze', '停', '停止', '停下', '别动', '取消', '算了',
]);
const YES_WORDS = /^(?:好|好的|可以|行|允许|同意|确认|对|是的|yes|yeah|yep|ok|okay|allow|approve|do it)$/i;
const NO_WORDS = /^(?:不|不要|不行|不可以|不同意|不允许|拒绝|不用|别|取消|no|nope|deny|denied|reject|don't|do not)$/i;

function normalizeWord(text) {
  return String(text || '').trim().toLowerCase().replace(/[。.!！,，?？]+$/g, '').trim();
}

function isStopWord(text) {
  const value = normalizeWord(text).replace(/^(?:hey|ok|okay|please|嗯|哎|喂)\s+/, '');
  if (!value) return false;
  if (STOP_WORDS.has(value)) return true;
  const parts = value.split(/\s+/);
  return parts.length >= 2 && parts.length <= 3 && parts.every(part => part === parts[0]) && STOP_WORDS.has(parts[0]);
}

function confirmAnswer(text) {
  const value = normalizeWord(text);
  if (YES_WORDS.test(value)) return true;
  if (NO_WORDS.test(value)) return false;
  return null;
}

function noChangeHint(command) {
  if (/return|enter/i.test(command)) {
    return `No visible screen change after ${command}. In web browsers or background input, Return may not submit the form: try clicking the Search or Submit button or focusing the field first.`;
  }
  return `No visible screen change after ${command}. Verify the target position or try a different control.`;
}

/// Live Standard runtime: voice/text utterances → planner turns → line commands
/// executed while the model is still writing.
///
/// One run at a time. A new utterance or an explicit interrupt bumps runId,
/// aborts the model request, cancels queued actions and drops late responses.
export class Live {
  constructor({
    screen, engine, emit = () => {}, getModel = () => null, actuatorFactory, realtimeFactory, background = null,
    maxTurns = 5, confirmTimeoutMs = 60000, now = () => Date.now(), maxTokens = 600,
    settleTimeoutMs = 1500, settlePollMs = 250,
    replanPollMs = 700, replanGraceMs = 1200, replanChangeRatio = 0.12,
    partialDeciderTimeoutMs = 2500,
    onTrace = () => {},
  } = {}) {
    this.screen = screen;
    this.engine = engine;
    this.emit = emit;
    this.getModel = getModel;
    this.maxTurns = maxTurns;
    this.confirmTimeoutMs = confirmTimeoutMs;
    this.now = now;
    this.maxTokens = maxTokens;
    this.settleTimeoutMs = settleTimeoutMs;
    this.settlePollMs = settlePollMs;
    this.replanPollMs = replanPollMs;
    this.replanGraceMs = replanGraceMs;
    this.replanChangeRatio = replanChangeRatio;
    this._lastActionAt = 0;
    this._elementLabels = new Map();
    this._changingAreas = new Map();
    this.partialDeciderTimeoutMs = partialDeciderTimeoutMs;
    this._partialTurn = null;
    this._partialDeciding = null;
    this._partialDeciderAbort = null;
    this.onTrace = onTrace;
    this._currentTurn = 0;
    this.actuatorFactory = actuatorFactory;
    this.realtimeFactory = realtimeFactory;
    this.background = background;
    this.realtime = null;
    this.realtimeInfo = null;
    this.realtimeFeatures = null;
    this._nativeReplyText = '';
    this._nativeStreamId = '';
    this._nativeAssistantClosed = true;
    this._nativeUserPartial = '';
    this._nativeCaptureInFlight = false;
    this.actuator = null;
    this.screenStarted = false;
    this.capabilities = { ...DEFAULT_CAPABILITIES };
    this.conversation = [];
    this._activeReply = '';
    this.running = false;
    this.phase = 'idle';
    this.runId = 0;
    this.currentAbort = null;
    this.task = '';
    this.notes = [];
    this.confirmed = [];
    this.transcript = [];
    this.recent = [];
    this.feedback = [];
    this.lastTyped = false;
    this.lastTypedText = '';
    this.lastScroll = null;
    this.pendingConfirms = new Map();
    this.modelName = '';
    this.latestFrame = null;
    this._pendingActions = Promise.resolve();
  }

  status() {
    return {
      running: this.running, phase: this.phase, task: this.task,
      model: this.modelName || '', notes: this.notes.length,
      capabilities: { ...this.capabilities }, mode: capabilityMode(this.capabilities),
      runtime: this.realtime ? 'native' : 'standard',
      realtime: this.realtimeInfo ? { ...this.realtimeInfo } : null,
    };
  }

  _emitLive(payload) { this.emit({ live: payload }); }

  _trace(entry) {
    try { this.onTrace({ ...entry, run: this.runId }); } catch { /* diagnostics never break Live */ }
  }

  _setPhase(phase, force = false) {
    if (!force && this.phase === phase) return;
    this.phase = phase;
    this._emitLive({ kind: 'state', phase, task: this.task, running: this.running, capabilities: { ...this.capabilities } });
  }

  _nativeTools() {
    const tools = [{
      name: 'get_current_time',
      description: 'Return the current local time and time zone.',
      parameters: { type: 'object', properties: {} },
    }];
    if (this.background) {
      tools.push(
        { name: 'delegate_background_task', description: 'Hand a long-running task to the background agent. It keeps running while the user talks with you; the result is announced later.', parameters: { type: 'object', properties: { task: { type: 'string' }, expect: { type: 'string' } }, required: ['task'] } },
        { name: 'list_background_tasks', description: 'List background tasks and their current status.', parameters: { type: 'object', properties: {} } },
        { name: 'append_background_task', description: 'Add a requirement to a queued or running background task.', parameters: { type: 'object', properties: { task_id: { type: 'string' }, requirement: { type: 'string' } }, required: ['task_id', 'requirement'] } },
        { name: 'cancel_background_task', description: 'Cancel a queued or running background task.', parameters: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'] } },
      );
    }
    if (this.capabilities.control && this.capabilities.screen) {
      tools.push({
        name: 'computer_command',
        description: 'Run one Live computer command line (click X Y, double X Y, drag X1 Y1 X2 Y2, scroll X Y DX DY, type "text", press KEY[+KEY], open "App or URL", point/box/circle/arrow/highlight/clear). Coordinates use the latest screenshot pixels.',
        parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
      });
    }
    return tools;
  }

  async _startRealtime() {
    const modelInfo = this.getModel();
    const Provider = resolveRealtimeProvider(modelInfo?.config);
    if (!Provider || !modelInfo?.key) return false;
    let ready = false;
    const callbacks = {
      instructions: nativeSystemPrompt(this.capabilities),
      capabilities: { ...this.capabilities },
      tools: this._nativeTools(),
      onAudio: ({ data, sampleRate }) => {
        if (!this.running) return;
        this._emitLive({ kind: 'audio', data, sampleRate: sampleRate || this.realtimeInfo?.outputSampleRate || 24000 });
      },
      onTranscript: entry => this._handleNativeTranscript(entry),
      onToolCall: call => { void this._handleNativeToolCall(call); },
      onSpeechStarted: () => this._onNativeSpeechStarted(),
      onState: state => this._handleNativeState(state),
      onError: error => {
        const message = String(error?.message || error || '').slice(0, 160);
        this._trace({ type: 'native_error', error: message });
        if (ready && this.running) this._emitLive({ kind: 'notice', code: 'LIVE_NATIVE_ERROR', text: `原生实时语音出错：${message}` });
      },
      onClose: () => {
        if (!ready || !this.running || !this.realtime) return;
        this.realtime = null;
        this.realtimeInfo = null;
        this.realtimeFeatures = null;
        this._emitLive({ kind: 'notice', code: 'LIVE_NATIVE_CLOSED', text: '原生实时语音连接已断开，请重新进入 Live。' });
        this._setPhase('listening', true);
      },
    };
    try {
      const provider = this.realtimeFactory
        ? this.realtimeFactory(modelInfo.config, modelInfo.key, callbacks)
        : createRealtimeProvider(modelInfo.config, modelInfo.key, callbacks);
      const features = provider.features || Provider.capabilities || {};
      this.realtime = provider;
      this.realtimeFeatures = features;
      this.realtimeInfo = {
        id: Provider.id, label: Provider.label,
        inputSampleRate: features.inputSampleRate || 16000,
        outputSampleRate: features.outputSampleRate || 24000,
        canInterrupt: features.clientInterrupt !== false,
      };
      await provider.connect();
      ready = true;
      return true;
    } catch (error) {
      this.realtime = null;
      this.realtimeInfo = null;
      this.realtimeFeatures = null;
      const message = String(error?.message || error || '').slice(0, 160);
      this._trace({ type: 'native_fallback', error: message });
      this._emitLive({ kind: 'notice', code: 'LIVE_NATIVE_FALLBACK', text: `原生实时语音连接失败，已回退普通语音模式（${message}）。` });
      return false;
    }
  }

  _handleNativeState(state) {
    if (!this.running) return;
    if (state === 'thinking') this._setPhase('thinking');
    else if (state === 'speaking') this._setPhase('speaking');
    else if (state === 'listening') {
      this._finishNativeAssistant();
      this._setPhase('listening');
    } else if (state === 'closed' && this.realtime) {
      this.realtime = null;
      this.realtimeInfo = null;
      this.realtimeFeatures = null;
      this._emitLive({ kind: 'notice', code: 'LIVE_NATIVE_CLOSED', text: '原生实时语音连接已断开，请重新进入 Live。' });
      this._setPhase('listening', true);
    }
  }

  _onNativeSpeechStarted() {
    if (!this.running) return;
    this._finishNativeAssistant();
    this._emitLive({ kind: 'interrupt', reason: 'barge-in' });
    this._setPhase('listening', true);
    if (this.capabilities.screen) void this._sendNativeScreen();
  }

  async _sendNativeScreen() {
    if (!this.running || !this.capabilities.screen || !this.screenStarted || !this.realtime?.sendImage) return;
    if (this._nativeCaptureInFlight) return;
    this._nativeCaptureInFlight = true;
    try {
      const captured = await this._captureForTurn({});
      if (!this.running || !captured?.frame) return;
      this.realtime?.sendImage({ data: captured.frame.data, mimeType: captured.frame.mimeType });
      this._trace({ type: 'native_image', scope: captured.frame.scope || 'desktop', image: `${captured.frame.width}x${captured.frame.height}` });
    } catch (error) {
      const raw = String(error?.message || error);
      this._trace({ type: 'native_capture_error', error: raw.slice(0, 160) });
      this._emitLive({ kind: 'notice', code: 'LIVE_SCREEN_PERMISSION', text: '没能读取屏幕：请检查系统设置里的屏幕录制权限，或关闭屏幕共享继续语音对话。' });
    } finally {
      this._nativeCaptureInFlight = false;
    }
  }

  _handleNativeTranscript(entry = {}) {
    if (!this.running) return;
    if (entry.role === 'user') {
      if (entry.final) {
        const full = String(entry.text || this._nativeUserPartial || '').trim();
        this._nativeUserPartial = '';
        if (full) {
          if (this.pendingConfirms.size) {
            const answer = confirmAnswer(full);
            if (answer !== null) {
              const [id] = [...this.pendingConfirms.keys()];
              this.confirm(id, answer);
              return;
            }
          }
          if (isStopWord(full)) {
            this._trace({ type: 'utterance', source: 'voice', text: full, model: this.modelName, stop: true, mode: 'native' });
            this.interrupt('stop-word');
            return;
          }
          this._rememberConversation('user', full);
          this._emitLive({ kind: 'user_text', text: full, final: true });
        }
      } else {
        const delta = String(entry.delta ?? entry.text ?? '');
        if (delta) {
          this._nativeUserPartial += delta;
          this._emitLive({ kind: 'user_text', text: this._nativeUserPartial });
        }
      }
      return;
    }
    if (!this._nativeReplyText || this._nativeAssistantClosed) {
      this._nativeReplyText = '';
      this._nativeStreamId = randomUUID();
      this._nativeAssistantClosed = false;
    }
    const piece = entry.final
      ? (this._nativeReplyText ? '' : String(entry.text || ''))
      : String(entry.delta ?? entry.text ?? '');
    if (piece) {
      this._nativeReplyText += piece;
      this._emitLive({ kind: 'assistant_text', text: piece, delta: true, streamId: this._nativeStreamId });
      this._setPhase('speaking');
    }
  }

  _finishNativeAssistant() {
    const text = this._nativeReplyText.trim();
    if (text) this._rememberConversation('assistant', text);
    this._nativeReplyText = '';
    this._nativeAssistantClosed = true;
  }

  _askNative(value, { source = 'text' } = {}) {
    if (this.pendingConfirms.size) {
      const answer = confirmAnswer(value);
      if (answer !== null) {
        this._emitLive({ kind: 'input', text: value, source });
        const [id] = [...this.pendingConfirms.keys()];
        this.confirm(id, answer);
        return { accepted: true, confirm: answer };
      }
    }
    if (isStopWord(value)) {
      this._emitLive({ kind: 'input', text: value, source });
      this._trace({ type: 'utterance', source, text: value, model: this.modelName, stop: true, mode: 'native' });
      this.interrupt('stop-word');
      return { accepted: true, stop: true };
    }
    this.runId += 1;
    this._abortRun();
    this._cancelPartial();
    for (const [, pending] of this.pendingConfirms) pending.resolve(false);
    this.pendingConfirms.clear();
    this.task = value;
    this._activeReply = '';
    this._nativeReplyText = '';
    this._nativeStreamId = '';
    this._nativeUserPartial = '';
    this._nativeAssistantClosed = true;
    const modelInfo = this.getModel();
    this.modelName = modelInfo?.config?.model || this.modelName;
    this._emitLive({ kind: 'input', text: value, source });
    this._trace({ type: 'utterance', source, text: value, model: this.modelName, mode: 'native' });
    this._setPhase('thinking', true);
    void (async () => {
      try {
        if (this.capabilities.screen) await this._sendNativeScreen();
        if (!this.running) return;
        const sent = this.realtime?.sendText(value);
        if (!sent) this._emitLive({ kind: 'notice', code: 'LIVE_NATIVE_ERROR', text: '原生实时语音连接不可用，请退出后重试。' });
      } catch (error) {
        this._trace({ type: 'native_error', error: String(error?.message || error).slice(0, 160) });
        this._emitLive({ kind: 'notice', code: 'LIVE_NATIVE_ERROR', text: '原生实时语音请求没发出去。' });
      }
    })();
    return { accepted: true, run: this.runId };
  }

  async _handleNativeToolCall(call = {}) {
    let result;
    try {
      if (call.name === 'get_current_time') {
        const now = new Date(this.now());
        result = { ok: true, now: now.toISOString(), local: now.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }), timeZone: 'Asia/Shanghai' };
      } else if (call.name === 'delegate_background_task') {
        if (!this.background) result = { ok: false, error: 'background tasks are unavailable' };
        else {
          const task = String(call.arguments?.task || '').trim();
          if (!task) result = { ok: false, error: 'empty task' };
          else {
            const job = await this.background.delegate(task, { expect: String(call.arguments?.expect || ''), source: 'voice' });
            result = { ok: true, job };
          }
        }
      } else if (call.name === 'list_background_tasks') {
        result = this.background ? { ok: true, jobs: this.background.list(10) } : { ok: false, error: 'background tasks are unavailable' };
      } else if (call.name === 'append_background_task') {
        result = this.background
          ? await this.background.append(call.arguments?.task_id, call.arguments?.requirement)
          : { ok: false, error: 'background tasks are unavailable' };
      } else if (call.name === 'cancel_background_task') {
        result = this.background
          ? await this.background.cancel(call.arguments?.task_id)
          : { ok: false, error: 'background tasks are unavailable' };
      } else if (call.name === 'computer_command') {
        if (!this.capabilities.control || !this.capabilities.screen) {
          result = { ok: false, error: 'computer control is off' };
        } else {
          const commandText = String(call.arguments?.command || '').trim();
          if (!commandText) result = { ok: false, error: 'empty command' };
          else {
            const captured = await this._captureForTurn({});
            const frame = captured.frame;
            const parsed = parseLine(commandText, { width: frame.width, height: frame.height });
            if (parsed?.error || !parsed?.command) result = { ok: false, error: parsed?.error || 'invalid command' };
            else {
              const outcome = await this._handleParsed({ command: parsed.command }, { frame, run: this.runId });
              const ok = !outcome?.refused && !outcome?.skipped;
              result = { ok, ...(outcome?.feedback ? { feedback: outcome.feedback } : {}) };
            }
          }
        }
      } else {
        result = { ok: false, error: `unknown tool: ${call.name}` };
      }
    } catch (error) {
      result = { ok: false, error: String(error?.message || error).slice(0, 200) };
    }
    this._trace({ type: 'native_tool', name: call.name || '', ok: result.ok === true });
    this.realtime?.sendToolResult(call.id, result, { name: call.name });
  }

  async _handleBackgroundCommand(cmd) {
    const jobs = this.background;
    if (!jobs) {
      this._sayBackground('后台任务现在用不了。');
      return { ok: false, refused: true, done: true, mutated: false, feedback: 'background jobs unavailable' };
    }
    try {
      if (cmd.verb === 'bg_delegate') {
        const job = await jobs.delegate(cmd.text, { source: 'voice' });
        this._sayBackground(`好，我放到后台慢慢做，任务编号 ${job.id}。`);
        return { ok: true, done: true, mutated: false, feedback: `background job delegated: ${job.id}` };
      }
      if (cmd.verb === 'bg_list') {
        const list = jobs.list(8);
        if (!list.length) this._sayBackground('现在后台没有任务。');
        else {
          const parts = list.map(job => `${trimTask(job.task, 28)}，${statusLabel(job.status)}`);
          this._sayBackground(`后台有 ${list.length} 个任务：${parts.join('；')}。`);
        }
        return { ok: true, done: true, mutated: false, feedback: `background jobs: ${list.map(job => `${job.id}:${job.status}`).join(', ') || 'none'}` };
      }
      if (cmd.verb === 'bg_append') {
        const outcome = await jobs.append(cmd.id, cmd.text);
        this._sayBackground(outcome.ok ? '好，给这个后台任务补上了。' : '这个后台任务现在没法追加要求，可能已经结束了。');
        return { ok: outcome.ok, done: true, mutated: false, refused: !outcome.ok, feedback: `background append: ${outcome.ok ? 'ok' : outcome.reason}` };
      }
      if (cmd.verb === 'bg_cancel') {
        const outcome = await jobs.cancel(cmd.id);
        this._sayBackground(outcome.ok ? '好，这个后台任务停下了。' : '没找到这个后台任务，可能已经结束了。');
        return { ok: outcome.ok, done: true, mutated: false, refused: !outcome.ok, feedback: `background cancel: ${outcome.ok ? 'ok' : outcome.reason}` };
      }
    } catch (error) {
      const message = String(error?.message || error).slice(0, 120);
      this._sayBackground(`后台任务没操作成：${message}`);
      return { ok: false, refused: true, done: true, mutated: false, feedback: `background error: ${message}` };
    }
    return { ok: false, refused: true, done: true, mutated: false, feedback: 'unknown background command' };
  }

  _sayBackground(text) {
    const clean = stripMarkdownForSpeech(text);
    if (!clean) return;
    this._activeReply = this._activeReply ? `${this._activeReply} ${clean}` : clean;
    this._emitLive({ kind: 'say', text: clean, id: randomUUID() });
  }

  /// Speak a message from outside a user turn: standard voice uses local TTS,
  /// native realtime asks its model to say it aloud.
  announce(text) {
    if (!this.running) return false;
    const clean = stripMarkdownForSpeech(text).slice(0, 420);
    if (!clean) return false;
    if (this.realtime) {
      try {
        const sent = this.realtime.sendText(`后台任务通知：${clean} 请用一到两句自然口语把结果简短告诉用户。`);
        if (sent) this._setPhase('thinking');
        return sent;
      } catch { return false; }
    }
    this._emitLive({ kind: 'say', text: clean, id: randomUUID() });
    this._rememberConversation('assistant', clean);
    return true;
  }

  announceBackground(job) {
    if (!job) return;
    const title = trimTask(job.task, 36) || '后台任务';
    if (job.status === 'completed') {
      const summary = String(job.summary || '').replace(/\s+/g, ' ').trim().slice(0, 280);
      this.announce(summary ? `后台任务「${title}」完成了：${summary}` : `后台任务「${title}」完成了。`);
    } else if (job.status === 'failed') {
      const reason = String(job.error || '未知原因').replace(/\s+/g, ' ').trim().slice(0, 140);
      this.announce(`后台任务「${title}」没做成：${reason}`);
    }
  }

  _ensureActuator() {
    if (!this.screen) throw new Error('LIVE_SCREEN_MISSING');
    if (!this.actuator) {
      this.actuator = this.actuatorFactory
        ? this.actuatorFactory(this.screen, event => this._handleActuatorEvent(event))
        : new LiveActuator(this.screen, { onEvent: event => this._handleActuatorEvent(event) });
    }
    return this.actuator;
  }

  _rememberConversation(role, content) {
    const text = String(content ?? '').replace(/\s+/g, ' ').trim().slice(0, 2000);
    if (!text) return;
    this.conversation.push({ role, content: text });
    while (this.conversation.length > 12) this.conversation.shift();
    let total = this.conversation.reduce((sum, entry) => sum + entry.content.length, 0);
    while (total > 12000 && this.conversation.length > 2) {
      total -= this.conversation.shift().content.length;
    }
  }

  _handleActuatorEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'say') {
      this.transcript.push({ role: 'assistant', text: event.text, at: this.now() });
      this._activeReply = this._activeReply ? `${this._activeReply} ${event.text || ''}`.trim() : String(event.text || '');
      this._emitLive({ kind: 'say', text: event.text, id: randomUUID() });
      this._setPhase('speaking');
    } else if (event.type === 'note') {
      if (event.text) this.notes.push(String(event.text).slice(0, 200));
      this._emitLive({ kind: 'note', text: event.text || '' });
    } else if (event.type === 'done') {
      this._emitLive({ kind: 'done', summary: event.text || '' });
      const clean = stripMarkdownForSpeech(event.text || '');
      const norm = value => String(value || '').replace(/\s+/g, '').toLowerCase();
      if (clean && !norm(this._activeReply).includes(norm(clean))) {
        this._activeReply = this._activeReply ? `${this._activeReply} ${clean}` : clean;
        this._emitLive({ kind: 'say', text: clean, id: randomUUID() });
        this._setPhase('speaking');
      }
    } else if (event.type === 'draw') {
      this._emitLive({
        kind: 'draw', command: event.command, screenshot: event.screenshot || null,
        windowBounds: event.windowBounds || null,
      });
    } else if (event.type === 'cursor') {
      this._emitLive({ kind: 'cursor', x: event.x, y: event.y });
    }
  }

  async start() {
    if (this.running) return this.status();
    this.running = true;
    this.runId += 1;
    this.task = '';
    this.notes = [];
    this.confirmed = [];
    this.transcript = [];
    this.recent = [];
    this.feedback = [];
    this.conversation = [];
    this.realtime = null;
    this.realtimeInfo = null;
    this.realtimeFeatures = null;
    this._nativeReplyText = '';
    this._nativeStreamId = '';
    this._nativeAssistantClosed = true;
    this._nativeUserPartial = '';
    this.actuator = null;
    this.screenStarted = false;
    this.capabilities = { ...DEFAULT_CAPABILITIES };
    this.latestFrame = null;
    await this._startRealtime();
    this._setPhase('listening', true);
    this._emitLive({ kind: 'capabilities', capabilities: { ...this.capabilities } });
    return this.status();
  }

  async stop() {
    if (!this.running) return this.status();
    this.running = false;
    this.runId += 1;
    this._abortRun();
    this._cancelPartial();
    for (const [id, pending] of this.pendingConfirms) pending.resolve(false);
    this.pendingConfirms.clear();
    const realtime = this.realtime;
    this.realtime = null;
    this.realtimeInfo = null;
    this.realtimeFeatures = null;
    if (realtime) { try { await realtime.disconnect(); } catch { /* best effort */ } }
    if (this.screenStarted) { try { await this.screen?.close(); } catch { /* best effort */ } }
    this.screenStarted = false;
    this.actuator = null;
    this.latestFrame = null;
    this.capabilities = { ...DEFAULT_CAPABILITIES };
    this.task = '';
    this._setPhase('idle', true);
    this._emitLive({ kind: 'interrupt', reason: 'stopped' });
    return this.status();
  }

  /// Switch voice/screen/control capabilities without recreating the session.
  /// Control implies screen; turning screen off also turns control off. Context
  /// and task identity stay; an in-flight turn is interrupted for safety.
  async setCapabilities(input = {}) {
    const next = normalizeCapabilities(input, this.capabilities);
    const changed = next.screen !== this.capabilities.screen || next.control !== this.capabilities.control;
    if (!changed) return this.status();
    if (next.screen && !this.screenStarted) {
      if (!this.screen) throw new Error('LIVE_SCREEN_MISSING');
      try {
        await this.screen.start();
        this.screenStarted = true;
      } catch (error) {
        throw new Error(`LIVE_SCREEN_START_FAILED: ${String(error?.message || error).slice(0, 160)}`);
      }
    }
    if (!next.screen && this.screenStarted) {
      try { await this.screen?.close(); } catch { /* best effort */ }
      this.screenStarted = false;
      this.latestFrame = null;
      this.actuator = null;
    }
    this.capabilities = next;
    if (this.realtime) {
      try {
        this.realtime.updateCapabilities({ ...this.capabilities }, { instructions: nativeSystemPrompt(this.capabilities), tools: this._nativeTools() });
      } catch (error) { this._trace({ type: 'native_capability_error', error: String(error?.message || error).slice(0, 160) }); }
    }
    if (this.running && (this.phase !== 'listening' || this.currentAbort)) {
      this.interrupt('capabilities');
    }
    if (this.running) this._setPhase('listening', true);
    this._emitLive({ kind: 'capabilities', capabilities: { ...this.capabilities } });
    return this.status();
  }

  _abortRun() {
    try { this.currentAbort?.abort(new Error('INTERRUPTED')); } catch { /* ignored */ }
    this.currentAbort = null;
  }

  /// Called when the user starts speaking or presses stop: drop the current run,
  /// stop speech, keep the session alive.
  interrupt(reason = 'user') {
    if (!this.running) return this.status();
    this.runId += 1;
    this._abortRun();
    this._cancelPartial();
    if (this.realtime) { try { this.realtime.interrupt(); } catch { /* best effort */ } }
    this._nativeReplyText = '';
    this._nativeAssistantClosed = true;
    for (const [id, pending] of this.pendingConfirms) pending.resolve(false);
    this.pendingConfirms.clear();
    this._emitLive({ kind: 'interrupt', reason });
    this._setPhase('listening', true);
    return this.status();
  }

  /// Raw PCM16 base64 microphone chunks from the native audio layer.
  audioChunk(data) {
    if (!this.running || !this.realtime) return false;
    return this.realtime.sendAudio(String(data || ''));
  }

  confirm(id, approved) {
    const pending = this.pendingConfirms.get(id);
    if (!pending) return false;
    this.pendingConfirms.delete(id);
    pending.resolve(approved === true);
    this._emitLive({ kind: 'confirm_resolved', id, approved: approved === true });
    return true;
  }

  /// Accept one utterance (voice transcript or typed text). Runs in the background;
  /// returns at once so the caller (server request) never blocks.
  ask(text, { source = 'text', model = null } = {}) {
    const value = String(text ?? '').trim().slice(0, MAX_INPUT_CHARS);
    if (!this.running) return { accepted: false, reason: 'NOT_RUNNING' };
    if (!value) return { accepted: false, reason: 'EMPTY' };
    if (this.realtime) return this._askNative(value, { source });
    // Speculative early starts are only safe in explicit computer-control mode.
    // Voice/screen conversations wait for the final transcript instead.
    if (source === 'partial') {
      if (!this.capabilities.control) return { accepted: false, reason: 'NOT_EARLY' };
      return this._askPartial(value, model);
    }
    if (source === 'voice' && this._partialTurn) {
      return this._finalAfterPartial(value, { source, model });
    }
    return this._askNormal(value, { source, model });
  }

  _askNormal(value, { source, model }) {
    // While a confirmation is waiting, a spoken yes/no answers it instead of
    // becoming a brand new task ("允许" / "拒绝").
    if (this.pendingConfirms.size) {
      const answer = confirmAnswer(value);
      if (answer !== null) {
        this._emitLive({ kind: 'input', text: value, source });
        const [id] = [...this.pendingConfirms.keys()];
        this.confirm(id, answer);
        return { accepted: true, confirm: answer };
      }
    }
    // Whole-utterance stop words stop the running task without a model call.
    if (isStopWord(value)) {
      this._emitLive({ kind: 'input', text: value, source });
      this._trace({ type: 'utterance', source, text: value, model: this.modelName, stop: true });
      this.interrupt('stop-word');
      this._emitLive({ kind: 'say', text: '好，停了', id: randomUUID() });
      return { accepted: true, stop: true };
    }
    if (this.capabilities.control) return this._startRun(value, { source, model });
    return this._startVoiceRun(value, { source, model });
  }

  _cancelPartial() {
    this._partialDeciding = null;
    if (this._partialDeciderAbort) {
      try { this._partialDeciderAbort.abort(new Error('CANCELLED')); } catch { /* ignored */ }
      this._partialDeciderAbort = null;
    }
    this._partialTurn = null;
  }

  /// Partial voice result (Freefall-style early start):
  /// - a deterministic local scroll runs immediately without a model;
  /// - anything else goes to a tiny YES/NO decider asking whether the partial
  ///   transcript already states a complete request. Only on YES does a run
  ///   begin; the final transcript later upgrades its task text instead of
  ///   starting a second run.
  _askPartial(value, model) {
    if (this.phase !== 'listening' || this._partialDeciding || this._partialTurn) {
      return { accepted: false, reason: 'BUSY' };
    }
    const instant = instantCommand(value);
    if (instant) {
      if (!instant.name.startsWith('scroll')) return { accepted: false, reason: 'NOT_EARLY' };
      const started = this._startRun(value, { source: 'partial', model });
      if (started.accepted) {
        this._partialTurn = { kind: 'instant', runId: started.run, text: value };
      }
      return started;
    }
    if (Array.from(value).length < 4) return { accepted: false, reason: 'SHORT' };
    const modelInfo = model || this.getModel();
    if (!modelInfo?.config || !modelInfo?.key) return { accepted: false, reason: 'NO_MODEL' };
    const token = {};
    this._partialDeciding = token;
    const abort = new AbortController();
    this._partialDeciderAbort = abort;
    this._decidePartial(value, modelInfo, abort.signal).then(complete => {
      if (this._partialDeciderAbort === abort) this._partialDeciderAbort = null;
      if (this._partialDeciding !== token) return;
      this._partialDeciding = null;
      if (!complete || !this.running || this.phase !== 'listening') return;
      const started = this._startRun(value, { source: 'partial', model: modelInfo });
      if (started.accepted) {
        this._partialTurn = { kind: 'model', runId: started.run, text: value };
      }
    }).catch(() => {
      if (this._partialDeciderAbort === abort) this._partialDeciderAbort = null;
      if (this._partialDeciding === token) this._partialDeciding = null;
    });
    return { accepted: true, deciding: true };
  }

  async _decidePartial(text, modelInfo, signal) {
    const timer = new AbortController();
    const timeout = setTimeout(() => timer.abort(new Error('DECIDER_TIMEOUT')), this.partialDeciderTimeoutMs);
    const combined = AbortSignal.any([signal, timer.signal]);
    try {
      const result = await streamLive(this.engine, modelInfo.config, modelInfo.key, {
        systemPrompt: 'You decide whether a partial speech transcript already states a complete, actionable request for a computer assistant. The speaker may still be talking. Answer with exactly YES or NO.',
        messages: [{ role: 'user', content: `Partial transcript: ${JSON.stringify(text)}` }],
        signal: combined,
        maxTokens: 4,
        temperature: 0,
      }, {});
      const answer = String(result.text || '').trim().toLowerCase();
      const complete = /^yes\b/.test(answer) || /^y$/.test(answer);
      this._trace({
        type: 'partial_decider', text, complete,
        ms: result.durationMs, error: result.errorMessage || undefined,
      });
      return complete;
    } catch (error) {
      this._trace({
        type: 'partial_decider', text, complete: false,
        error: String(error?.message || error).slice(0, 120),
      });
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  _finalAfterPartial(value, { source, model }) {
    const partial = this._partialTurn;
    this._partialTurn = null;
    this._cancelPartial();
    const norm = input => String(input || '').toLowerCase().replace(/[\s。.!！?？,，、]+/g, '');
    if (partial && norm(partial.text) === norm(value)) {
      this._trace({ type: 'utterance', source, text: value, merged: true });
      return { accepted: true, merged: true };
    }
    if (partial && partial.kind === 'model') {
      if (partial.runId === this.runId && this.phase !== 'listening') {
        this.task = value;
        this.feedback.push(`The user finished speaking; full request: ${JSON.stringify(value)}`);
        this._trace({ type: 'utterance', source, text: value, refined: true });
        this._emitLive({ kind: 'refine', text: value });
        return { accepted: true, refined: true };
      }
      // The early task already ended; do not run it a second time.
      this._trace({ type: 'utterance', source, text: value, late: true });
      return { accepted: true, late: true };
    }
    // Early instant scroll, but the complete sentence differs: handle it as
    // the real request (the scroll already happened harmlessly).
    return this._askNormal(value, { source, model });
  }

  _beginRun(value, { source, model, kind }) {
    this.runId += 1;
    this._abortRun();
    this._cancelPartial();
    for (const [, pending] of this.pendingConfirms) pending.resolve(false);
    this.pendingConfirms.clear();
    const run = this.runId;
    const abort = new AbortController();
    this.currentAbort = abort;
    this.task = value;
    this._activeReply = '';
    this._emitLive({ kind: 'input', text: value, source });
    this._emitLive({ kind: 'interrupt', reason: 'new-request' });
    const modelInfo = model || this.getModel();
    this.modelName = modelInfo?.config?.model || '';
    this._trace({ type: 'utterance', source, text: value, model: this.modelName, turns: this.maxTurns, mode: kind });
    return { run, signal: abort.signal, modelInfo };
  }

  _handleRunFailure(run, error) {
    if (run !== this.runId) return;
    const raw = String(error?.message || error);
    this._trace({ type: 'failure', error: raw.slice(0, 300) });
    if (raw.startsWith('LIVE_CAPTURE_FAILED') || /screencapture failed|could not create image from display/i.test(raw)) {
      const code = this.capabilities.control ? 'LIVE_PERMISSION' : 'LIVE_SCREEN_PERMISSION';
      this._emitLive({
        kind: 'notice', code,
        text: this.capabilities.control
          ? '没能读取屏幕：请在弹窗里点「去授权」重新允许屏幕录制，授权后重启 pupu 再开 Live。'
          : '没能读取屏幕：请检查系统设置里的屏幕录制权限，或关闭屏幕共享继续语音对话。',
      });
    } else if (raw.startsWith('LIVE_SCREEN_START_FAILED') || raw === 'LIVE_SCREEN_MISSING') {
      this._emitLive({
        kind: 'notice', code: 'LIVE_SCREEN_PERMISSION',
        text: '没能开启屏幕共享：请检查系统设置里的屏幕录制权限。',
      });
    } else {
      this._emitLive({ kind: 'notice', text: raw.slice(0, 200), code: 'LIVE_FAILED' });
    }
    this._emitLive({ kind: 'turn', phase: 'end', reason: 'error' });
    this._setPhase('listening', true);
  }

  _startRun(value, { source = 'text', model = null } = {}) {
    const { run, signal, modelInfo } = this._beginRun(value, { source, model, kind: 'control' });
    this._rememberConversation('user', value);
    this._runTask(value, run, signal, modelInfo)
      .catch(error => this._handleRunFailure(run, error));
    return { accepted: true, run };
  }

  _startVoiceRun(value, { source = 'text', model = null } = {}) {
    const { run, signal, modelInfo } = this._beginRun(value, { source, model, kind: 'voice' });
    this._runVoiceTask(value, run, signal, modelInfo)
      .catch(error => this._handleRunFailure(run, error));
    return { accepted: true, run };
  }

  /// Standard Live voice conversation with an ordinary text model. No screen
  /// access and no actuator unless screen sharing is explicitly on.
  async _runVoiceTask(text, run, signal, modelInfo) {
    const alive = () => run === this.runId && this.running && !signal.aborted;
    this._setPhase('thinking', true);
    this._emitLive({ kind: 'turn', phase: 'start' });
    this.feedback = [];
    if (!modelInfo?.config || !modelInfo?.key) {
      this._emitLive({ kind: 'notice', text: 'Live 需要先配置模型。请在设置里选好模型后再试。', code: 'MODEL_NOT_CONFIGURED' });
      this._emitLive({ kind: 'turn', phase: 'end', reason: 'error' });
      this._setPhase('listening', true);
      return;
    }
    const screenMode = this.capabilities.screen && !this.capabilities.control;
    let systemPrompt = voiceSystemPrompt();
    let messages;
    let images = [];
    let frame = null;
    let front = null;
    // Assistant history must use content blocks: the SDK token estimator and
    // provider converters iterate assistant blocks rather than a plain string.
    const prior = this.conversation.map(entry => entry.role === 'assistant'
      ? {
          role: 'assistant', content: [{ type: 'text', text: entry.content }],
          timestamp: this.now(), stopReason: 'stop',
          api: modelInfo?.config?.api || 'openai-completions',
          provider: modelInfo?.config?.provider || 'pupu-custom',
          model: modelInfo?.config?.model || 'pupu',
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        }
      : { role: 'user', content: entry.content });
    if (screenMode) {
      this._setPhase('observing', true);
      const captured = await this._captureForTurn({ signal });
      if (!alive()) return;
      frame = captured.frame;
      front = captured.front;
      const elements = captured.elements;
      const actuator = this._ensureActuator();
      actuator.setElementTokens?.(elements?.elements || []);
      this._elementLabels = new Map();
      for (const element of elements?.elements || []) {
        if (element?.element_index !== undefined) {
          this._elementLabels.set(element.element_index,
            String(element.label || element.title || element.value || '').trim());
        }
      }
      const cursor = await actuator.cursor(signal).catch(() => null);
      const context = buildScreenContext({
        task: text, frame, elements, conversation: this.conversation,
        app: front ? `${front.app || ''}${front.title ? ` — ${front.title.slice(0, 80)}` : ''}` : '',
        cursor,
      });
      this._trace({
        type: 'screen_turn', app: front?.app || '', window: (front?.title || '').slice(0, 80),
        scope: frame?.scope || 'desktop', image: `${frame?.width || 0}x${frame?.height || 0}`,
        model: modelInfo?.config?.model || '',
      });
      systemPrompt = screenSystemPrompt();
      messages = [...prior, { role: 'user', content: context }];
      images = [{ data: frame.data, mimeType: frame.mimeType }];
    } else {
      messages = [...prior, { role: 'user', content: text }];
    }
    this._setPhase('thinking', true);
    const streamId = randomUUID();
    let fullText = '';
    let spoken = false;
    const emitChunk = chunk => {
      if (!chunk || !alive()) return;
      if (!spoken) { spoken = true; this._setPhase('speaking'); }
      this._emitLive({ kind: 'say', text: chunk, delta: true, streamId });
    };
    const replyParser = new ScreenReplyParser({
      parseLine: line => parseLine(line, { width: frame?.width ?? null, height: frame?.height ?? null }),
      onSpeech: emitChunk,
      onCommand: command => {
        this._pendingActions = this._pendingActions.then(async () => {
          if (!alive()) return;
          const outcome = await this._handleParsed({ command }, { frame, run, signal });
          if (outcome?.feedback) this.feedback.push(outcome.feedback);
        }).catch(() => {});
      },
      onIgnored: line => {
        this._trace({ type: 'screen_ignored_command', line });
        if (screenMode) this.feedback.push(`Ignored non-overlay command: ${line}`);
      },
    });
    const streamResult = await streamLive(this.engine, modelInfo.config, modelInfo.key, {
      systemPrompt, messages, images, signal,
      maxTokens: this.maxTokens,
      temperature: screenMode ? 0.3 : 0.5,
      onDelta: delta => {
        if (!alive()) return;
        fullText += delta;
        replyParser.feed(delta);
      },
    }, {});
    if (!alive()) return;
    replyParser.flush();
    await this._pendingActions;
    if (!alive()) return;
    this._trace({
      type: 'planner', turn: 1, mode: screenMode ? 'screen' : 'voice',
      stopReason: streamResult.stopReason, ms: streamResult.durationMs,
      firstTokenMs: streamResult.firstTokenMs,
      error: streamResult.errorMessage || undefined,
      text: String(fullText || '').slice(0, 3000),
    });
    if (streamResult.stopReason === 'error') {
      this._emitLive({ kind: 'notice', text: `Live 模型请求失败：${(streamResult.errorMessage || '未知错误').slice(0, 160)}`, code: 'LIVE_MODEL_ERROR' });
    }
    this.recent.push(summarizeTurn(text, false, fullText));
    this.recent = this.recent.slice(-8);
    this._rememberConversation('user', text);
    if (fullText.trim()) this._rememberConversation('assistant', fullText.trim());
    this._emitLive({ kind: 'turn', phase: 'end', reason: 'answered' });
    this._setPhase('listening', true);
  }

  async _runTask(text, run, signal, modelInfo) {
    const alive = () => run === this.runId && this.running && !signal.aborted;
    this._setPhase('thinking', true);
    this._emitLive({ kind: 'turn', phase: 'start' });
    this.feedback = [];
    this.lastTyped = false;
    this.lastTypedText = '';

    // Instant commands are computer-control shortcuts; voice and screen modes
    // must never take this shortcut.
    const instant = this.capabilities.control && this.capabilities.screen ? instantCommand(text) : null;
    if (instant) {
      this._trace({ type: 'instant', name: instant.name });
      const handled = await this._runInstant(instant, text, run, signal);
      if (handled && alive()) {
        this._emitLive({ kind: 'turn', phase: 'end', reason: 'done' });
        this._setPhase('listening', true);
      }
      if (handled) return;
      if (!alive()) return;
    }

    if (!modelInfo?.config || !modelInfo?.key) {
      this._emitLive({ kind: 'notice', text: 'Live 需要先配置模型。请在设置里选好模型后再试。', code: 'MODEL_NOT_CONFIGURED' });
      this._emitLive({ kind: 'turn', phase: 'end', reason: 'error' });
      this._setPhase('listening', true);
      return;
    }

    let turn = 0;
    let completed = false;
    let lastTurnKey = '';
    while (alive() && turn < this.maxTurns) {
      turn += 1;
      this._currentTurn = turn;
      const taskText = this.task || text;
      // Always observe fresh: one call returns the target window's screenshot
      // and accessibility table from the same snapshot (our HUD never appears).
      const captured = await this._captureForTurn({ signal });
      if (!alive()) return;
      const frame = captured.frame;
      const front = captured.front;
      const elements = captured.elements;
      const actuator = this._ensureActuator();
      actuator.setElementTokens?.(elements?.elements || []);
      this._elementLabels = new Map();
      for (const element of elements?.elements || []) {
        if (element?.element_index !== undefined) {
          this._elementLabels.set(
            element.element_index,
            String(element.label || element.title || element.value || '').trim(),
          );
        }
      }
      const cursor = await actuator.cursor(signal).catch(() => null);
      this._trace({
        type: 'turn', turn, maxTurns: this.maxTurns, app: front?.app || '',
        window: (front?.title || '').slice(0, 80), scope: frame.scope || 'desktop',
        appElements: Boolean(elements?.lines?.length || elements?.text),
        appElementCount: Array.isArray(elements?.elements) ? elements.elements.length : 0,
        image: `${frame.width}x${frame.height}`, model: modelInfo?.config?.model || '',
      });
      const context = buildLiveContext({
        task: taskText, frame, turn, maxTurns: this.maxTurns, feedback: this.feedback,
        confirmed: this.confirmed, notes: this.notes, elements, recent: this.recent,
        conversation: this.conversation,
        app: front ? `${front.app || ''}${front.title ? ` — ${front.title.slice(0, 80)}` : ''}` : '',
        cursor,
      });

      // Commands stream in; execute each complete line as it arrives, off the read loop.
      this.lastTyped = false;
      this.lastTypedText = '';
      let done = false;
      let doneHandled = false;
      let refused = false;
      let mutated = false;
      let lastCheckable = '';
      let sawCommand = false;
      let hadParseError = false;
      let turnAbort = null;
      const turnCommands = [];
      const parser = new LineParser({ width: frame.width, height: frame.height, includeProse: true });
      const queueItem = parsed => {
        this._pendingActions = this._pendingActions.then(async () => {
          if (!alive() || doneHandled) return;
          const outcome = await this._handleParsed(parsed, { frame, run, signal });
          if (outcome?.feedback) this.feedback.push(outcome.feedback);
          if (outcome?.command) turnCommands.push(outcome.command);
          if (outcome?.mutated) mutated = true;
          if (outcome?.checkable) lastCheckable = outcome.checkable;
          if (outcome?.done) {
            done = true; doneHandled = true;
            try { turnAbort?.abort(); } catch { /* done */ }
          }
          if (outcome?.refused) refused = true;
        }).catch(() => {});
      };
      const feedParsed = items => {
        for (const parsed of items) {
          if (parsed.error) {
            hadParseError = true;
            this.feedback.push(`error: ${parsed.error}`);
          } else if (parsed.prose) {
            // A plain prose line is a user-facing reply, not an internal
            // command; never read out coordinates or command syntax.
            const clean = stripMarkdownForSpeech(parsed.prose);
            if (!clean) continue;
            if (!this._activeReply.includes(clean)) {
              this._activeReply = this._activeReply ? `${this._activeReply} ${clean}` : clean;
              this._emitLive({ kind: 'say', text: clean, id: randomUUID() });
              this._setPhase('speaking');
            }
          } else if (parsed.command) {
            sawCommand = true;
            queueItem(parsed);
          }
        }
      };
      turnAbort = new AbortController();
      const combined = AbortSignal.any([signal, turnAbort.signal]);
      let replanNeeded = false;
      let streamOpen = true;
      const watchAbort = new AbortController();
      const watch = this._watchForUnexpectedChange(frame, {
        run,
        signal: AbortSignal.any([signal, watchAbort.signal]),
        stillWatching: () => streamOpen && !sawCommand && alive(),
      }).then(outcome => {
        if (outcome?.replan) {
          replanNeeded = true;
          try { turnAbort?.abort(); } catch { /* aborted */ }
        }
      }).catch(() => {});
      const streamResult = await streamLive(this.engine, modelInfo.config, modelInfo.key, {
        systemPrompt: liveSystemPrompt(),
        messages: [{ role: 'user', content: context }],
        images: [{ data: frame.data, mimeType: frame.mimeType }],
        signal: combined,
        maxTokens: this.maxTokens,
        temperature: 0.2,
        onDelta: delta => {
          if (!alive()) return;
          feedParsed(parser.feed(delta));
        },
      }, {});
      feedParsed(parser.flush());
      streamOpen = false;
      watchAbort.abort();
      await watch;
      this._trace({
        type: 'planner', turn, stopReason: streamResult.stopReason,
        ms: streamResult.durationMs, firstTokenMs: streamResult.firstTokenMs,
        error: streamResult.errorMessage || undefined,
        text: String(streamResult.text || '').slice(0, 3000),
      });
      // Wait for the queued commands to finish; an interruption stops them by runId.
      await this._pendingActions;
      if (!alive()) return;
      if (streamResult.stopReason === 'error' && !replanNeeded) {
        this._emitLive({ kind: 'notice', text: `Live 模型请求失败：${(streamResult.errorMessage || '未知错误').slice(0, 160)}`, code: 'LIVE_MODEL_ERROR' });
        this.feedback.push(`model error: ${(streamResult.errorMessage || '').slice(0, 120)}`);
      }
      if (this.recent.length === 0 || mutated || done || refused || replanNeeded) {
        // Keep a short running summary for later turns.
        this.recent.push(summarizeTurn(taskText, done, streamResult.text));
        this.recent = this.recent.slice(-8);
      }
      if (replanNeeded && alive()) {
        this.feedback.push('The screen changed on its own while you were planning; look at the new screenshot before acting.');
        if (turn >= this.maxTurns) break;
        this._setPhase('thinking');
        continue;
      }
      // Wait (bounded) for the screen to react to our own actions. No
      // coordinates are discarded because of a hash: model latency alone used
      // to make every frame look "stale".
      let screenChanged = true;
      if (mutated) {
        const settled = await this._settle(frame, { run, signal });
        screenChanged = settled.changed;
        if (!screenChanged && lastCheckable) this.feedback.push(noChangeHint(lastCheckable));
      }
      if (done) {
        if (mutated && !screenChanged && lastCheckable && turn < this.maxTurns) {
          done = false;
          this.feedback.push(
            'You wrote done, but your last action changed nothing on screen, so it may not have taken effect. ' +
            'If the task was already complete before it, reply with done alone; otherwise try another way.',
          );
        } else {
          completed = true;
          break;
        }
      }
      if (refused) break;
      if (!mutated) {
        // A malformed line or a reply with no command and no speech used to end
        // silently. Give the planner one correction turn with the parse error.
        if (!done && (hadParseError || !String(streamResult.text || '').trim()) && turn < this.maxTurns) {
          this.feedback.push(hadParseError
            ? 'Your last reply did not run because a line was malformed. Put exactly one valid command on each line, and add a short say line for the user.'
            : 'Your last reply had no runnable command and no spoken response. Reply with valid command lines, or say something to the user.');
          this._setPhase('thinking');
          continue;
        }
        break; // answer only: wait for the user
      }
      const turnKey = turnCommands.join('|');
      if (turnKey && turnKey === lastTurnKey && !screenChanged) {
        this._emitLive({ kind: 'notice', text: '试了同样的操作但画面没变，我先停下。', code: 'LIVE_NO_PROGRESS' });
        break;
      }
      lastTurnKey = turnKey;
      if (turn >= this.maxTurns) break;
      this._setPhase('thinking');
    }
    if (!alive()) return;
    if (!this._activeReply) {
      const fallback = completed ? '好了。' : '这一步没成功，我先停一下。';
      this._activeReply = fallback;
      this._emitLive({ kind: 'say', text: fallback, id: randomUUID() });
    }
    if (this._activeReply) this._rememberConversation('assistant', this._activeReply);
    this._emitLive({ kind: 'turn', phase: 'end', reason: completed ? 'done' : 'idle' });
    this._setPhase('listening', true);
  }

  /// Screenshot + accessibility from one window snapshot; desktop fallback when
  /// the target window cannot be read (never leaves Live blind).
  async _captureForTurn({ signal } = {}) {
    if (!this.screen || !this.screenStarted) throw new Error('LIVE_SCREEN_NOT_STARTED');
    const front = await this.screen.frontWindow({ signal }).catch(() => null);
    if (front && typeof this.screen.captureWindow === 'function') {
      try {
        const frame = await this.screen.captureWindow(front, { signal, tree: true });
        this.latestFrame = frame;
        return { frame, front, elements: frame.elements || null };
      } catch (error) {
        this._trace({ type: 'window-capture-fallback', error: String(error?.message || error).slice(0, 200) });
      }
    }
    const frame = await this._rememberFrame(await this.screen.capture({ signal }));
    const elements = front
      ? await this.screen.accessibility(front.pid, front.windowId, { signal, maxElements: 120 }).catch(() => null)
      : null;
    return { frame, front, elements };
  }

  /// Capture without the accessibility walk, so the current snapshot's element
  /// tokens stay valid while polling for screen changes.
  async _quietCapture(signal) {
    if (!this.screen || !this.screenStarted) throw new Error('LIVE_SCREEN_NOT_STARTED');
    const front = await this.screen.frontWindow({ signal }).catch(() => null);
    if (front && typeof this.screen.captureWindow === 'function') {
      try {
        // Signature-only capture: no JPEG conversion, no base64, no AX walk.
        const frame = await this.screen.captureWindow(front, { signal, tree: false, image: false });
        this.latestFrame = frame;
        return frame;
      } catch { /* fall through to desktop */ }
    }
    const frame = await this.screen.capture({ signal });
    this.latestFrame = frame;
    return frame;
  }

  /// While the model is planning (before its first command), watch for a big
  /// unexpected screen change and re-plan from a fresh picture. Small
  /// animations are ignored by the coarse signature; our own recent actions
  /// get a short grace window; a change inside an area that already changed
  /// on its own (a video, a ticker) is not a new surprise (Freefall's
  /// replan watch idea).
  async _watchForUnexpectedChange(base, { run, signal, stillWatching }) {
    while (run === this.runId && !signal?.aborted) {
      await sleep(this.replanPollMs, signal);
      if (!stillWatching()) return null;
      if (this.now() - this._lastActionAt < this.replanGraceMs) continue;
      const fresh = await this._quietCapture(signal).catch(() => null);
      if (!fresh || run !== this.runId || signal?.aborted) continue;
      const change = sceneChange(base, fresh);
      if (change.ratio < this.replanChangeRatio || !change.rect) continue;
      const key = `${base.pid || 0}:${base.windowId || 0}`;
      const areas = this._changingAreas.get(key) || [];
      const margin = 1;
      const known = areas.some(area => change.rect.x >= area.x - margin
        && change.rect.y >= area.y - margin
        && change.rect.x + change.rect.w <= area.x + area.w + margin
        && change.rect.y + change.rect.h <= area.y + area.h + margin);
      if (known) continue;
      if (areas.length >= 8) areas.shift();
      areas.push(change.rect);
      this._changingAreas.set(key, areas);
      this._trace({ type: 'replan', turn: this._currentTurn, ratio: Number(change.ratio.toFixed(3)) });
      return { replan: true, ratio: change.ratio };
    }
    return null;
  }

  async _rememberFrame(frame) {
    this.latestFrame = frame;
    return frame;
  }

  async _settle(previous, { run, signal, timeout = this.settleTimeoutMs }) {
    const started = this.now();
    for (;;) {
      if (run !== this.runId || signal?.aborted) throw new Error('INTERRUPTED');
      await sleep(this.settlePollMs, signal);
      const frame = await this._quietCapture(signal);
      if (!previous || !sameScene(previous, frame)) return { frame, changed: true };
      if (this.now() - started >= timeout) return { frame, changed: false };
    }
  }

  async _runInstant(instant, text, run, signal) {
    if (!this.running || run !== this.runId) return false;
    if (!this.capabilities.control || !this.capabilities.screen) return false;
    let commands = [];
    const actuator = this._ensureActuator();
    if (instant.pointer) {
      const cursor = await actuator.cursor(signal);
      if (!cursor) {
        this._emitLive({ kind: 'notice', text: '没找到鼠标位置，先点一下屏幕或直接说要点哪里。', code: 'NO_CURSOR' });
        return true;
      }
      // get_cursor_position is already in desktop pixels: no screenshot scale.
      commands = [{ verb: 'click', x: cursor.x, y: cursor.y, button: instant.pointer.button, count: instant.pointer.count }];
    } else if (instant.repeatScroll) {
      const last = this.lastScroll && this.now() - this.lastScroll.at < 15000 ? this.lastScroll : null;
      if (!last) {
        this._emitLive({ kind: 'notice', text: '刚才没有滚动过，直接说往哪边滚就行。', code: 'NO_LAST_SCROLL' });
        return true;
      }
      const cmd = last.cmd;
      const factor = instant.repeatScroll === 'more' ? 1 : 0.5;
      commands = [{ ...cmd, dx: cmd.dx * factor, dy: cmd.dy * factor }];
    } else {
      commands = instant.commands || [];
    }
    // Local commands never wait for a screenshot: scrolling and keys do not
    // depend on pixels, so they must keep working even when a picture is slow.
    for (const cmd of commands) {
      if (!this.running || run !== this.runId || signal?.aborted) return true;
      const outcome = await this._handleParsed({ command: cmd }, { frame: null, run, signal, instant: true });
      if (outcome?.feedback) this.feedback.push(outcome.feedback);
      if (instant.name.startsWith('scroll') && outcome?.ok) this.lastScroll = { cmd, at: this.now() };
    }
    return true;
  }

  /// One parsed line: safety gate, optional confirmation, execution.
  async _handleParsed(parsed, { frame, run, signal }) {
    const cmd = parsed.command;
    if (!cmd) return {};
    if (run !== this.runId || !this.running || signal?.aborted) return { skipped: true };
    if (isBackgroundVerb(cmd.verb)) return this._handleBackgroundCommand(cmd);
    if (isOverlayVerb(cmd.verb)) {
      if (!this.capabilities.screen) return { feedback: `${describeCommand(cmd)} -> refused (screen sharing is off)`, refused: true };
    } else if (isControlVerb(cmd.verb)) {
      if (!this.capabilities.control || !this.capabilities.screen) {
        return { feedback: `${describeCommand(cmd)} -> refused (computer control is off)`, refused: true };
      }
    }
    const assessment = assessCommand(cmd, {
      lastTyped: this.lastTyped,
      lastTypedText: this.lastTypedText,
      elementLabel: (cmd.verb === 'el_press' || cmd.verb === 'el_type')
        ? (this._elementLabels?.get(cmd.index) || '')
        : '',
    });
    if (assessment.verdict === 'deny') {
      return { feedback: `${describeCommand(cmd)} -> refused (${assessment.why})`, refused: true };
    }
    if (assessment.verdict === 'confirm') {
      const approved = await this._askConfirm(confirmPrompt(assessment), run, signal);
      if (!approved) {
        return { feedback: `${describeCommand(cmd)} -> not confirmed, stopped`, refused: true };
      }
      this.confirmed.push(describeCommand(cmd));
    }

    if (cmd.verb === 'done') {
      this._handleActuatorEvent({ type: 'done', text: cmd.text || '' });
      return { ok: true, mutated: false, done: true, feedback: `done: ${cmd.text || ''}` };
    }
    if (isControlVerb(cmd.verb)) this._setPhase('acting');
    this._emitLive({ kind: 'action', command: describeCommand(cmd), verb: cmd.verb });
    this._lastActionAt = this.now();
    let result;
    try {
      result = await this._ensureActuator().execute(cmd, frame, signal);
    } catch (error) {
      if (signal?.aborted || run !== this.runId) return { skipped: true };
      result = { ok: false, text: String(error?.message || error).slice(0, 200) };
    }
    if (run !== this.runId) return { skipped: true };
    this._trace({
      type: 'action', turn: this._currentTurn, command: describeCommand(cmd),
      ok: result.ok, detail: result.ok ? undefined : result.text,
    });
    if (cmd.verb === 'type' || cmd.verb === 'el_type') {
      this.lastTyped = true;
      this.lastTypedText = cmd.text;
    } else if (cmd.verb !== 'wait' && cmd.verb !== 'say' && cmd.verb !== 'note') this.lastTyped = false;
    if (cmd.verb === 'say' || cmd.verb === 'note' || cmd.verb === 'point' || cmd.verb === 'box'
      || cmd.verb === 'circle' || cmd.verb === 'arrow' || cmd.verb === 'highlight' || cmd.verb === 'clear') {
      return { ok: true, mutated: false, feedback: '' };
    }
    if (cmd.verb === 'wait') return { ok: true, mutated: false, feedback: '' };
    const rendered = describeCommand(cmd);
    let checkable = '';
    if (cmd.verb === 'click' || cmd.verb === 'double' || cmd.verb === 'el_press') checkable = rendered;
    else if (cmd.verb === 'press' && (cmd.keys || []).some(key => ['return', 'enter'].includes(String(key).toLowerCase()))) checkable = rendered;
    const mutated = true;
    return {
      ok: result.ok, mutated, checkable, command: rendered,
      feedback: result.ok ? `${rendered} -> ok` : `${rendered} -> ${result.text || 'failed'}`,
    };
  }

  _askConfirm(prompt, run, signal) {
    const id = randomUUID();
    this._trace({ type: 'confirm', turn: this._currentTurn, id, title: prompt.title, detail: prompt.detail });
    this._emitLive({ kind: 'confirm', id, title: prompt.title, detail: prompt.detail, why: prompt.why });
    return new Promise(resolve => {
      let settled = false;
      const finish = approved => {
        if (settled) return;
        settled = true;
        this._trace({ type: 'confirm_answer', turn: this._currentTurn, id, approved: approved === true });
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pendingConfirms.delete(id);
        resolve(approved && run === this.runId ? true : false);
      };
      const timer = setTimeout(() => finish(false), this.confirmTimeoutMs);
      const onAbort = () => finish(false);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pendingConfirms.set(id, { resolve: finish, run });
    });
  }
}

function trimTask(task, max = 36) {
  return String(task || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function summarizeTurn(task, done, text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  const head = flat.slice(0, 120);
  return `user: ${task}${done ? ' | done' : ''}${head ? ` | ${head}` : ''}`;
}
