import { randomUUID } from 'node:crypto';
import { LineParser, describeCommand } from './commands.mjs';
import { streamLive } from './model.mjs';
import { instantCommand } from './instant.mjs';
import { assessCommand, confirmPrompt } from './safety.mjs';
import { liveSystemPrompt, buildLiveContext } from './prompt.mjs';
import { LiveActuator } from './actuator.mjs';
import { sameScene } from './screen.mjs';

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason || new Error('ABORTED'));
  const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
  const onAbort = () => { cleanup(); reject(signal.reason || new Error('ABORTED')); };
  const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

const POINTER_VERBS = new Set(['click', 'double', 'drag', 'scroll']);
const MAX_INPUT_CHARS = 2000;

/// Live Standard runtime: voice/text utterances → planner turns → line commands
/// executed while the model is still writing.
///
/// One run at a time. A new utterance or an explicit interrupt bumps runId,
/// aborts the model request, cancels queued actions and drops late responses.
export class Live {
  constructor({
    screen, engine, emit = () => {}, getModel = () => null, actuatorFactory,
    maxTurns = 5, confirmTimeoutMs = 60000, now = () => Date.now(), maxTokens = 600,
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
    this.onTrace = onTrace;
    this._currentTurn = 0;
    this.actuator = actuatorFactory
      ? actuatorFactory(screen, event => this._handleActuatorEvent(event))
      : new LiveActuator(screen, { onEvent: event => this._handleActuatorEvent(event) });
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
    };
  }

  _emitLive(payload) { this.emit({ live: payload }); }

  _trace(entry) {
    try { this.onTrace({ ...entry, run: this.runId }); } catch { /* diagnostics never break Live */ }
  }

  _setPhase(phase, force = false) {
    if (!force && this.phase === phase) return;
    this.phase = phase;
    this._emitLive({ kind: 'state', phase, task: this.task, running: this.running });
  }

  _handleActuatorEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'say') {
      this.transcript.push({ role: 'assistant', text: event.text, at: this.now() });
      this._emitLive({ kind: 'say', text: event.text, id: randomUUID() });
      this._setPhase('speaking');
    } else if (event.type === 'note') {
      if (event.text) this.notes.push(String(event.text).slice(0, 200));
      this._emitLive({ kind: 'note', text: event.text || '' });
    } else if (event.type === 'done') {
      this._emitLive({ kind: 'done', summary: event.text || '' });
    } else if (event.type === 'draw') {
      this._emitLive({ kind: 'draw', command: event.command, screenshot: event.screenshot || null });
    } else if (event.type === 'cursor') {
      this._emitLive({ kind: 'cursor', x: event.x, y: event.y });
    }
  }

  async start() {
    if (this.running) return this.status();
    if (!this.screen) throw new Error('LIVE_SCREEN_MISSING');
    await this.screen.start();
    this.running = true;
    this.runId += 1;
    this.task = '';
    this._setPhase('listening', true);
    return this.status();
  }

  async stop() {
    if (!this.running) return this.status();
    this.running = false;
    this.runId += 1;
    this._abortRun();
    for (const [id, pending] of this.pendingConfirms) pending.resolve(false);
    this.pendingConfirms.clear();
    try { await this.screen?.close(); } catch { /* best effort */ }
    this.task = '';
    this._setPhase('idle', true);
    this._emitLive({ kind: 'interrupt', reason: 'stopped' });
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
    for (const [id, pending] of this.pendingConfirms) pending.resolve(false);
    this.pendingConfirms.clear();
    this._emitLive({ kind: 'interrupt', reason });
    this._setPhase('listening', true);
    return this.status();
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
    this.runId += 1;
    this._abortRun();
    for (const [, pending] of this.pendingConfirms) pending.resolve(false);
    this.pendingConfirms.clear();
    const run = this.runId;
    const abort = new AbortController();
    this.currentAbort = abort;
    this.task = value;
    this._emitLive({ kind: 'input', text: value, source });
    this._emitLive({ kind: 'interrupt', reason: 'new-request' });
    const modelInfo = model || this.getModel();
    this.modelName = modelInfo?.config?.model || '';
    this._trace({ type: 'utterance', source, text: value, model: this.modelName, turns: this.maxTurns });
    this._runTask(value, run, abort.signal, modelInfo)
      .catch(error => {
        if (run !== this.runId) return;
        const raw = String(error?.message || error);
        this._trace({ type: 'failure', error: raw.slice(0, 300) });
        if (raw.startsWith('LIVE_CAPTURE_FAILED') || /screencapture failed|could not create image from display/i.test(raw)) {
          this._emitLive({
            kind: 'notice', code: 'LIVE_PERMISSION',
            text: '没能读取屏幕：请在弹窗里点「去授权」重新允许屏幕录制，授权后重启 pupu 再开 Live。',
          });
        } else {
          this._emitLive({ kind: 'notice', text: raw.slice(0, 200), code: 'LIVE_FAILED' });
        }
        this._emitLive({ kind: 'turn', phase: 'end', reason: 'error' });
        this._setPhase('listening', true);
      });
    return { accepted: true, run };
  }

  async _runTask(text, run, signal, modelInfo) {
    const alive = () => run === this.runId && this.running && !signal.aborted;
    this._setPhase('thinking', true);
    this._emitLive({ kind: 'turn', phase: 'start' });
    this.feedback = [];
    this.lastTyped = false;

    // Instant commands: no model call at all.
    const instant = instantCommand(text);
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

    let frame = null;
    let turn = 0;
    let completed = false;
    while (alive() && turn < this.maxTurns) {
      turn += 1;
      this._currentTurn = turn;
      if (!frame) frame = await this._rememberFrame(await this.screen.capture({ signal }));
      if (!alive()) return;

      const front = await this.screen.frontWindow({ signal }).catch(() => null);
      const elements = front
        ? await this.screen.accessibility(front.pid, front.windowId, { signal, maxElements: 120 }).catch(() => null)
        : null;
      const cursor = await this.actuator.cursor(signal).catch(() => null);
      this._trace({
        type: 'turn', turn, maxTurns: this.maxTurns, app: front?.app || '',
        window: (front?.title || '').slice(0, 80), appElements: Boolean(elements?.text),
        appElementCount: Array.isArray(elements?.elements) ? elements.elements.length : 0,
        image: `${frame.width}x${frame.height}`, model: modelInfo?.config?.model || '',
      });
      const context = buildLiveContext({
        task: text, frame, turn, maxTurns: this.maxTurns, feedback: this.feedback,
        confirmed: this.confirmed, notes: this.notes, elements, recent: this.recent,
        app: front ? `${front.app || ''}${front.title ? ` — ${front.title.slice(0, 80)}` : ''}` : '',
        cursor,
      });

      // Commands stream in; execute each complete line as it arrives, off the read loop.
      this.lastTyped = false;
      let done = false;
      let doneHandled = false;
      let stale = false;
      let refused = false;
      let mutated = false;
      let turnAbort = null;
      const parser = new LineParser({ width: frame.width, height: frame.height });
      const queueItem = parsed => {
        this._pendingActions = this._pendingActions.then(async () => {
          if (!alive() || doneHandled) return;
          const outcome = await this._handleParsed(parsed, { frame, run, signal });
          if (outcome?.feedback) this.feedback.push(outcome.feedback);
          if (outcome?.mutated) mutated = true;
          if (outcome?.done) {
            done = true; doneHandled = true;
            try { turnAbort?.abort(); } catch { /* done */ }
          }
          if (outcome?.stale) stale = true;
          if (outcome?.refused) refused = true;
        }).catch(() => {});
      };
      turnAbort = new AbortController();
      const combined = AbortSignal.any([signal, turnAbort.signal]);
      const streamResult = await streamLive(this.engine, modelInfo.config, modelInfo.key, {
        systemPrompt: liveSystemPrompt(),
        messages: [{ role: 'user', content: context }],
        images: [{ data: frame.data, mimeType: frame.mimeType }],
        signal: combined,
        maxTokens: this.maxTokens,
        temperature: 0.2,
        onDelta: delta => {
          if (!alive()) return;
          for (const parsed of parser.feed(delta)) {
            if (parsed.error) this.feedback.push(`error: ${parsed.error}`);
            else if (parsed.command) queueItem(parsed);
          }
        },
      }, {});
      for (const parsed of parser.flush()) {
        if (parsed.error) this.feedback.push(`error: ${parsed.error}`);
        else if (parsed.command) queueItem(parsed);
      }
      this._trace({
        type: 'planner', turn, stopReason: streamResult.stopReason,
        ms: streamResult.durationMs, firstTokenMs: streamResult.firstTokenMs,
        error: streamResult.errorMessage || undefined,
        text: String(streamResult.text || '').slice(0, 3000),
      });
      // Wait for the queued commands to finish; an interruption stops them by runId.
      await this._pendingActions;
      if (!alive()) return;
      if (streamResult.stopReason === 'error') {
        this._emitLive({ kind: 'notice', text: `Live 模型请求失败：${(streamResult.errorMessage || '未知错误').slice(0, 160)}`, code: 'LIVE_MODEL_ERROR' });
        this.feedback.push(`model error: ${(streamResult.errorMessage || '').slice(0, 120)}`);
      }
      if (this.recent.length === 0 || mutated || done || refused || stale) {
        // Keep a short running summary for later turns.
        this.recent.push(summarizeTurn(text, done, streamResult.text));
        this.recent = this.recent.slice(-8);
      }
      if (done || refused) { completed = done; break; }
      if (!mutated && !stale) break; // answer only: wait for the user
      if (turn >= this.maxTurns) break;

      // Screen changed by our actions: pick up the new picture before re-planning.
      this._setPhase('thinking');
      frame = await this._awaitChangedFrame(frame, { run, signal });
      if (!alive()) return;
    }
    if (!alive()) return;
    this._emitLive({ kind: 'turn', phase: 'end', reason: completed ? 'done' : 'idle' });
    this._setPhase('listening', true);
  }

  async _rememberFrame(frame) {
    this.latestFrame = frame;
    return frame;
  }

  async _awaitChangedFrame(previous, { run, signal, timeout = 1500 }) {
    const started = this.now();
    for (;;) {
      if (run !== this.runId || signal?.aborted) throw new Error('INTERRUPTED');
      await sleep(300, signal);
      const frame = await this.screen.capture({ signal });
      this.latestFrame = frame;
      if (!sameScene(previous, frame)) return frame;
      if (this.now() - started >= timeout) return frame;
    }
  }

  async _runInstant(instant, text, run, signal) {
    if (!this.running || run !== this.runId) return false;
    let commands = [];
    if (instant.pointer) {
      const cursor = await this.actuator.cursor(signal);
      const size = this.latestFrame || (await this.screen.capture({ signal }).then(frame => { this.latestFrame = frame; return frame; }));
      if (!cursor || !size) {
        this._emitLive({ kind: 'notice', text: '没找到鼠标位置，先点一下屏幕或直接说要点哪里。', code: 'NO_CURSOR' });
        return true;
      }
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
    // Only pointer/draw commands need a picture; open/type/press must keep
    // working even when screen capture permission is unavailable.
    const needsFrame = commands.some(cmd => ['click', 'double', 'drag', 'scroll', 'move', 'point', 'box', 'circle', 'arrow', 'highlight'].includes(cmd.verb));
    const frame = needsFrame
      ? (this.latestFrame || await this._rememberFrame(await this.screen.capture({ signal })))
      : this.latestFrame;
    for (const cmd of commands) {
      if (!this.running || run !== this.runId || signal?.aborted) return true;
      const outcome = await this._handleParsed({ command: cmd }, { frame, run, signal, instant: true });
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
    const assessment = assessCommand(cmd, { lastTyped: this.lastTyped, lastTypedText: this.lastTypedText });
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

    // Stale-coordinate guard: the screenshot the model looked at is old, and the
    // screen changed since — re-observe next turn instead of acting on old pixels.
    if (POINTER_VERBS.has(cmd.verb) && this.now() - (frame?.capturedAt || 0) > 2500) {
      if (run !== this.runId) return { skipped: true };
      const fresh = await this.screen.capture({ signal });
      this.latestFrame = fresh;
      if (!frame || !sameScene(frame, fresh)) {
        this._trace({ type: 'stale', turn: this._currentTurn, command: describeCommand(cmd) });
        return { feedback: `${describeCommand(cmd)} -> skipped: screen changed, coordinates are stale`, stale: true };
      }
      frame = fresh;
    }

    if (cmd.verb === 'done') {
      this._handleActuatorEvent({ type: 'done', text: cmd.text || '' });
      return { ok: true, mutated: false, done: true, feedback: `done: ${cmd.text || ''}` };
    }
    this._setPhase('acting');
    this._emitLive({ kind: 'action', command: describeCommand(cmd), verb: cmd.verb });
    let result;
    try {
      result = await this.actuator.execute(cmd, frame, signal);
    } catch (error) {
      if (signal?.aborted || run !== this.runId) return { skipped: true };
      result = { ok: false, text: String(error?.message || error).slice(0, 200) };
    }
    if (run !== this.runId) return { skipped: true };
    this._trace({
      type: 'action', turn: this._currentTurn, command: describeCommand(cmd),
      ok: result.ok, detail: result.ok ? undefined : result.text,
    });
    if (cmd.verb === 'type') {
      this.lastTyped = true;
      this.lastTypedText = cmd.text;
    } else if (cmd.verb !== 'wait' && cmd.verb !== 'say' && cmd.verb !== 'note') this.lastTyped = false;
    if (cmd.verb === 'say' || cmd.verb === 'note' || cmd.verb === 'point' || cmd.verb === 'box'
      || cmd.verb === 'circle' || cmd.verb === 'arrow' || cmd.verb === 'highlight' || cmd.verb === 'clear') {
      return { ok: true, mutated: false, feedback: '' };
    }
    if (cmd.verb === 'wait') return { ok: true, mutated: false, feedback: '' };
    const mutated = true;
    return {
      ok: result.ok, mutated,
      feedback: result.ok ? `${describeCommand(cmd)} -> ok` : `${describeCommand(cmd)} -> ${result.text || 'failed'}`,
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

function summarizeTurn(task, done, text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  const head = flat.slice(0, 120);
  return `user: ${task}${done ? ' | done' : ''}${head ? ` | ${head}` : ''}`;
}
