import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { textOf } from './screen.mjs';

const exec = promisify(execFile);

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason || new Error('ABORTED'));
  const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
  const onAbort = () => { cleanup(); reject(signal.reason || new Error('ABORTED')); };
  const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

function keyName(key) {
  const k = String(key || '').toLowerCase();
  if (k === 'enter') return 'return';
  if (k === 'esc') return 'escape';
  if (k === 'command') return 'cmd';
  if (k === 'control') return 'ctrl';
  if (k === 'alt') return 'option';
  return k;
}

/// Turns parsed commands into cua-driver calls and UI events.
///
/// Coordinates written by the model are in the (possibly downscaled) screenshot
/// it saw; the actuator maps them to full-size desktop screenshot pixels, which
/// cua-driver accepts under scope "desktop".
export class LiveActuator {
  constructor(screen, { onEvent = () => {}, openTarget } = {}) {
    this.screen = screen;
    this.onEvent = onEvent;
    this.openTarget = openTarget ?? defaultOpen;
  }

  /// Fresh accessibility elements for the current turn: #N commands are
  /// resolved to the snapshot's element_token (tokens stale on the next read).
  setElementTokens(elements) {
    this.elementTokens = new Map();
    for (const element of Array.isArray(elements) ? elements : []) {
      if (element?.element_index !== undefined && element?.element_token) {
        this.elementTokens.set(element.element_index, element.element_token);
      }
    }
  }

  async execute(cmd, frame, signal) {
    signal?.throwIfAborted?.();
    const sx = frame && frame.width > 0 && frame.fullWidth > 0 ? frame.fullWidth / frame.width : 1;
    const sy = frame && frame.height > 0 && frame.fullHeight > 0 ? frame.fullHeight / frame.height : 1;
    const px = value => Math.round(value * sx);
    const py = value => Math.round(value * sy);

    const win = frame?.scope === 'window' && Number.isInteger(frame.pid) && Number.isInteger(frame.windowId)
      ? { pid: frame.pid, window_id: frame.windowId }
      : null;
    const act = async (name, args) => {
      let raw = win
        ? await this.screen.call(name, { ...win, ...args, session: 'pupu-live' }, signal)
        : await this.screen.act(name, args, signal);
      // Background input is refused when the target window is on another Space
      // or its AX surface is unresolved. Retry the same window-scoped action in
      // the foreground instead of making the planner repeat the same click.
      if (win && raw?.isError && /off_space_or_ax_unresolved|background input refused/i.test(textOf(raw) || '')) {
        raw = await this.screen.call(name, { ...win, ...args, session: 'pupu-live', delivery_mode: 'foreground' }, signal);
      }
      if (raw?.isError) return { ok: false, text: (textOf(raw) || `${name} failed`).slice(0, 300) };
      return { ok: true, text: '' };
    };
    const actElement = async (name, args) => {
      const raw = await this.screen.call(name, { ...args, session: 'pupu-live' }, signal);
      if (raw?.isError) return { ok: false, text: (textOf(raw) || `${name} failed`).slice(0, 300) };
      return { ok: true, text: '' };
    };
    const tokenOf = index => {
      const token = this.elementTokens?.get(Number(index));
      return token || '';
    };

    switch (cmd.verb) {
      case 'click': {
        const args = { x: px(cmd.x), y: py(cmd.y), button: cmd.button || 'left' };
        if (cmd.count && cmd.count > 1) args.count = cmd.count;
        return act('click', args);
      }
      case 'double':
        return act('click', { x: px(cmd.x), y: py(cmd.y), button: 'left', count: 2 });
      case 'drag':
        return act('drag', { from_x: px(cmd.fromX), from_y: py(cmd.fromY), to_x: px(cmd.toX), to_y: py(cmd.toY) });
      case 'move': {
        this.onEvent({ type: 'cursor', x: px(cmd.x), y: py(cmd.y) });
        return { ok: true, text: '' };
      }
      case 'scroll': {
        const vertical = Math.abs(cmd.dy) >= Math.abs(cmd.dx);
        const delta = vertical ? cmd.dy : cmd.dx;
        const direction = vertical ? (delta >= 0 ? 'down' : 'up') : (delta >= 0 ? 'right' : 'left');
        const amount = Math.min(40, Math.max(1, Math.round(Math.abs(delta) / 40)));
        return act('scroll', {
          ...(Number.isFinite(cmd.x) ? { x: px(cmd.x), y: py(cmd.y) } : {}),
          direction, amount, by: 'line',
        });
      }
      case 'type':
        return act('type_text', { text: cmd.text });
      case 'el_press': {
        const token = tokenOf(cmd.index);
        if (!token) return { ok: false, text: `element #${cmd.index} is not in the current element list` };
        return actElement('click', { element_token: token, action: 'press' });
      }
      case 'el_type': {
        const token = tokenOf(cmd.index);
        if (!token) return { ok: false, text: `element #${cmd.index} is not in the current element list` };
        return actElement('type_text', { element_token: token, text: cmd.text });
      }
      case 'press': {
        const keys = (cmd.keys || []).map(keyName);
        const modifiers = keys.filter(key => ['cmd', 'ctrl', 'option', 'shift', 'fn'].includes(key));
        const plain = keys.filter(key => !['cmd', 'ctrl', 'option', 'shift', 'fn'].includes(key));
        if (modifiers.length && plain.length === 1) return act('hotkey', { keys: [...modifiers, plain[0]] });
        if (plain.length === 1 && !modifiers.length) return act('press_key', { key: plain[0] });
        return act('press_key', { key: keys[keys.length - 1], ...(modifiers.length ? { modifiers } : {}) });
      }
      case 'wait':
        await sleep(Math.min(10000, Math.max(0, cmd.ms || 0)), signal);
        return { ok: true, text: '' };
      case 'say':
        this.onEvent({ type: 'say', text: cmd.text });
        return { ok: true, text: '' };
      case 'note':
        this.onEvent({ type: 'note', text: cmd.text });
        return { ok: true, text: '' };
      case 'done':
        this.onEvent({ type: 'done', text: cmd.text || '' });
        return { ok: true, text: '' };
      case 'open': {
        try {
          await this.openTarget(cmd.target, signal);
          return { ok: true, text: '' };
        } catch (error) {
          return { ok: false, text: `open failed: ${error?.message || error}`.slice(0, 300) };
        }
      }
      // Drawings are overlay-only: the user's screen changes nothing. Coordinates
      // travel in full-size desktop screenshot pixels; the overlay maps them to the
      // screen rectangle using the screenshot size.
      case 'point':
      case 'box':
      case 'highlight':
      case 'circle':
      case 'arrow':
      case 'clear': {
        const shot = { width: frame?.fullWidth || frame?.width || 0, height: frame?.fullHeight || frame?.height || 0 };
        const scaled = scaledDraw(cmd, px, py, sx, sy);
        this.onEvent({
          type: 'draw', command: scaled, screenshot: shot,
          windowBounds: frame?.scope === 'window' ? (frame.windowBounds || null) : null,
        });
        return { ok: true, text: '' };
      }
      case 'hold':
      case 'release':
        return { ok: true, text: 'ignored' };
      default:
        return { ok: false, text: `unknown command: ${cmd.verb}` };
    }
  }

  async cursor(signal) {
    try {
      const raw = await this.screen.call('get_cursor_position', {}, signal);
      const structured = raw?.structuredContent || {};
      if (Number.isFinite(structured.x) && Number.isFinite(structured.y)) return { x: structured.x, y: structured.y };
      const text = textOf(raw);
      const match = /(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/.exec(text || '');
      if (match) return { x: Number(match[1]), y: Number(match[2]) };
    } catch { /* fall through */ }
    return null;
  }
}

export function cleanOpenTarget(target) {
  const raw = String(target || '').trim();
  const cleaned = raw.replace(/^(?:我的|我们的|你的|这个|那个|一下|请|帮我|帮忙)+/g, '').trim();
  return cleaned || raw;
}

async function defaultOpen(target, signal) {
  const original = String(target || '').trim();
  if (!original) throw new Error('empty target');
  const value = cleanOpenTarget(original);
  const abortSignal = signal ? { signal } : {};
  if (/^https?:\/\//i.test(value) || /^mailto:/i.test(value)) {
    await exec('/usr/bin/open', [value], { timeout: 8000, ...abortSignal });
    return;
  }
  if (value.startsWith('~') || value.startsWith('/')) {
    await exec('/usr/bin/open', [value.replace(/^~(?=\/|$)/, process.env.HOME || '~')], { timeout: 8000, ...abortSignal });
    return;
  }
  try {
    await exec('/usr/bin/open', ['-a', value], { timeout: 8000, ...abortSignal });
  } catch (error) {
    if (value !== original) await exec('/usr/bin/open', ['-a', original], { timeout: 8000, ...abortSignal });
    else throw error;
  }
}

function scaledDraw(cmd, px, py, sx, sy) {
  const scale = (sx + sy) / 2;
  switch (cmd.verb) {
    case 'point': return { ...cmd, x: px(cmd.x), y: py(cmd.y) };
    case 'box':
    case 'highlight': return { ...cmd, x: px(cmd.x), y: py(cmd.y), w: Math.round(cmd.w * sx), h: Math.round(cmd.h * sy) };
    case 'circle': return { ...cmd, x: px(cmd.x), y: py(cmd.y), r: Math.round(cmd.r * scale) };
    case 'arrow': return { ...cmd, x1: px(cmd.x1), y1: py(cmd.y1), x2: px(cmd.x2), y2: py(cmd.y2) };
    default: return { ...cmd };
  }
}
