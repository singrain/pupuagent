import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PNG } from 'pngjs';
import { CatalogDriver } from '../computer/computer-full.mjs';

const exec = promisify(execFile);

/// Live screen perception.
///
/// Capture is decoupled from model inference: we keep the newest frame and its
/// hash locally, and only send a frame to the model when the user spoke, the
/// screen changed (and the loop needs to look again), or after an action.
export class LiveScreen {
  constructor(root, { driverFactory, screenshotToJpeg, maxEdge = 1280 } = {}) {
    this.root = root;
    this.driverFactory = driverFactory ?? (() => new CatalogDriver(root));
    this.screenshotToJpeg = screenshotToJpeg ?? defaultToJpeg;
    this.maxEdge = maxEdge;
    this.driver = null;
    this.dir = null;
    this.seq = 0;
    this.latestFrame = null;
  }

  async start(signal) {
    if (this.driver) return;
    this.dir = join(tmpdir(), `pupu-live-${process.pid}-${Date.now()}`);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const driver = this.driverFactory();
    await driver.start(signal);
    this.driver = driver;
  }

  async close() {
    const driver = this.driver;
    this.driver = null;
    try { await driver?.close(); } catch { /* best effort */ }
    if (this.dir) await rm(this.dir, { recursive: true, force: true }).catch(() => {});
    this.dir = null;
  }

  async call(name, args = {}, signal) {
    if (!this.driver) throw new Error('LIVE_SCREEN_NOT_STARTED');
    return this.driver.call(name, args, signal);
  }

  /// Capture the desktop, downscale to a JPEG for the model, keep pixels in memory only.
  async capture({ signal, matterHash } = {}) {
    if (!this.driver) throw new Error('LIVE_SCREEN_NOT_STARTED');
    const seq = ++this.seq;
    const png = join(this.dir, `f${seq}.png`);
    const raw = await this.call('get_desktop_state', { screenshot_out_file: png, session: 'pupu-live' }, signal);
    if (raw?.isError) {
      const text = textOf(raw) || 'screen capture failed';
      await rm(png, { force: true }).catch(() => {});
      throw new Error(`LIVE_CAPTURE_FAILED: ${text.slice(0, 200)}`);
    }
    const structured = raw?.structuredContent || {};
    let data;
    let mimeType = 'image/png';
    let width = Number(structured.screenshot_width) || 0;
    let height = Number(structured.screenshot_height) || 0;
    let fullWidth = width || Number(structured.screen_width) || 0;
    let fullHeight = height || Number(structured.screen_height) || 0;
    const pngBytes = await readFile(png).catch(() => null);
    const signature = pngBytes ? sceneSignature(pngBytes) : null;
    try {
      const converted = await this.screenshotToJpeg(png, { maxEdge: this.maxEdge });
      data = converted.data;
      mimeType = converted.mimeType;
      width = converted.width;
      height = converted.height;
    } catch {
      // Fall back to the original PNG if conversion is unavailable.
      data = pngBytes ? pngBytes.toString('base64') : '';
      mimeType = 'image/png';
    } finally {
      await rm(png, { force: true }).catch(() => {});
    }
    const hash = createHash('sha1').update(data).digest('hex');
    const frame = {
      seq, data, mimeType, width, height, fullWidth, fullHeight,
      capturedAt: Date.now(), hash, signature,
      scope: 'desktop',
      scaleFactor: Number(structured.scale_factor) || 1,
      changed: this.latestFrame ? hash !== this.latestFrame.hash : true,
      matterHash: matterHash ?? hash,
    };
    this.latestFrame = frame;
    return frame;
  }

  /// Capture one application window (screenshot + optionally its accessibility
  /// table from the same snapshot), so our own HUD, a covering window or a
  /// different Space never ends up in the model's picture. Frame coordinates
  /// are window-local; the actuator sends them back with pid/window_id.
  async captureWindow(window, { signal, tree = true, image = true, maxElements = 120 } = {}) {
    if (!this.driver) throw new Error('LIVE_SCREEN_NOT_STARTED');
    if (!window?.pid || !window?.windowId) throw new Error('LIVE_WINDOW_MISSING');
    const seq = ++this.seq;
    const png = join(this.dir, `w${seq}.png`);
    const raw = await this.call('get_window_state', {
      pid: window.pid, window_id: window.windowId,
      include_screenshot: true, include_accessibility_tree: tree,
      max_depth: 10, max_elements: maxElements, timeout_ms: 1500,
      tree_format: 'both', screenshot_out_file: png, session: 'pupu-live',
    }, signal);
    if (raw?.isError) {
      const text = textOf(raw) || 'window capture failed';
      await rm(png, { force: true }).catch(() => {});
      const error = new Error(`LIVE_WINDOW_CAPTURE_FAILED: ${text.slice(0, 200)}`);
      error.reason = 'driver';
      throw error;
    }
    const structured = raw?.structuredContent || {};
    if (structured.screenshot_frame_valid === false) {
      await rm(png, { force: true }).catch(() => {});
      const error = new Error('LIVE_WINDOW_CAPTURE_FAILED: screenshot frame does not match the window snapshot');
      error.reason = 'frame-invalid';
      throw error;
    }
    const pngBytes = await readFile(png).catch(() => null);
    if (!pngBytes) {
      const error = new Error('LIVE_WINDOW_CAPTURE_FAILED: no screenshot returned');
      error.reason = 'no-image';
      throw error;
    }
    const signature = sceneSignature(pngBytes);
    const native = pngDimensions(pngBytes);
    let data = '';
    let mimeType = 'image/jpeg';
    let width = Number(structured.screenshot_width) || native?.width || 0;
    let height = Number(structured.screenshot_height) || native?.height || 0;
    let fullWidth = native?.width || width;
    let fullHeight = native?.height || height;
    if (!image) {
      // Watcher/settle passes only need pixels for the signature: skip JPEG
      // conversion and base64 entirely.
      await rm(png, { force: true }).catch(() => {});
      width = fullWidth;
      height = fullHeight;
    } else {
      try {
        const converted = await this.screenshotToJpeg(png, { maxEdge: this.maxEdge });
        data = converted.data;
        mimeType = converted.mimeType;
        width = converted.width;
        height = converted.height;
        if (!fullWidth || !fullHeight) {
          fullWidth = width;
          fullHeight = height;
        }
      } catch {
        data = pngBytes.toString('base64');
        mimeType = 'image/png';
        if (!width || !height) {
          width = fullWidth || 0;
          height = fullHeight || 0;
        }
      } finally {
        await rm(png, { force: true }).catch(() => {});
      }
    }
    const hash = createHash('sha1').update(image && data ? data : pngBytes).digest('hex');
    const text = typeof structured.tree_markdown === 'string'
      ? structured.tree_markdown
      : (raw.content || []).filter(block => block?.type === 'text').map(block => block.text).join('\n');
    const elements = Array.isArray(structured.elements) ? structured.elements : [];
    const frame = {
      seq, data, mimeType, width, height, fullWidth, fullHeight,
      capturedAt: Date.now(), hash, signature,
      scope: 'window', pid: window.pid, windowId: window.windowId,
      windowBounds: structured.window_bounds || window.bounds || null,
      elements: tree
        ? {
            text: String(text || '').trim(),
            elements,
            lines: elementLines(elements),
            snapshotId: structured.snapshot_id || null,
            truncated: structured.elements_complete === false || structured.truncated === true,
            degraded: structured.degraded === true ? structured.degraded_reason || 'degraded' : null,
          }
        : null,
      changed: this.latestFrame ? hash !== this.latestFrame.hash : true,
      matterHash: hash,
    };
    this.latestFrame = frame;
    return frame;
  }

  /// The app window in front of the others (never our own windows).
  async frontWindow({ signal } = {}) {
    try {
      const raw = await this.call('list_windows', { on_screen_only: true }, signal);
      const windows = raw?.structuredContent?.windows;
      if (!Array.isArray(windows)) return null;
      const candidates = windows
        .filter(win => win && win.is_on_screen && Number.isInteger(win.window_id) && Number.isInteger(win.pid)
          && !/^(pupu|pupuhelper|pupu\.app)$/i.test(String(win.app_name || '').trim())
          && !(win.minimized === true)
          && (win.z_index === null || win.z_index === undefined || win.z_index >= 0));
      if (!candidates.length) return null;
      const sorted = candidates.slice().sort((a, b) => (b.z_index ?? -1) - (a.z_index ?? -1));
      const front = sorted[0];
      return {
        pid: front.pid, windowId: front.window_id, app: front.app_name || '', title: front.title || '',
        bounds: front.bounds || null,
      };
    } catch {
      return null;
    }
  }

  /// Read-only accessibility outline of one window (structured text, no pixels).
  async accessibility(pid, windowId, { signal, maxElements = 120 } = {}) {
    try {
      const raw = await this.call('get_window_state', {
        pid, window_id: windowId, include_screenshot: false, include_accessibility_tree: true,
        max_depth: 10, max_elements: maxElements, timeout_ms: 1500, tree_format: 'both',
      }, signal);
      if (!raw || raw.isError) return null;
      const structured = raw.structuredContent || {};
      const text = typeof structured.tree_markdown === 'string'
        ? structured.tree_markdown
        : (raw.content || []).filter(block => block?.type === 'text').map(block => block.text).join('\n');
      const elements = Array.isArray(structured.elements) ? structured.elements : [];
      return {
        text: String(text || '').trim(),
        elements,
        lines: elementLines(elements),
        snapshotId: structured.snapshot_id || null,
        truncated: structured.elements_complete === false || structured.truncated === true,
        degraded: structured.degraded === true ? structured.degraded_reason || 'degraded' : null,
      };
    } catch {
      return null;
    }
  }

  /// One pointer/keyboard command. Coordinates are full-size desktop screenshot pixels.
  async act(name, args, signal) {
    return this.call(name, { scope: 'desktop', session: 'pupu-live', ...args }, signal);
  }
}

function pngDimensions(bytes) {
  if (!bytes || bytes.length < 24) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/// Compact `#N role "label"` lines for the planner prompt. `#N` is the
/// element's `element_index`; its token stays out of the prompt and is only
/// used when a command (`press #N`, `type #N "..."`) refers to it.
export function elementLines(elements, { limit = 80 } = {}) {
  const clip = (value, max = 60) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const lines = [];
  for (const element of (Array.isArray(elements) ? elements : []).slice(0, limit)) {
    if (element?.element_index === undefined || !element?.element_token) continue;
    const label = clip(element.label || element.title || '');
    const value = clip(element.value || '');
    let line = `#${element.element_index} ${clip(element.role || 'element', 24)}`;
    if (label) line += ` "${label}"`;
    if (value && value !== label) line += ` value="${value}"`;
    if (element.enabled === false) line += ' (disabled)';
    lines.push(line);
  }
  return lines;
}

export function textOf(result) {
  return (result?.content || [])
    .filter(block => block?.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim();
}

async function defaultToJpeg(pngPath, { maxEdge = 1280 } = {}) {
  const out = `${pngPath}.jpg`;
  await exec('/usr/bin/sips', ['-Z', String(maxEdge), '-s', 'format', 'jpeg', '-s', 'formatOptions', '72', pngPath, '--out', out], { timeout: 8000 });
  const [bytes, info] = await Promise.all([
    readFile(out),
    exec('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', out], { timeout: 4000 }),
  ]);
  await rm(out, { force: true }).catch(() => {});
  const width = Number(/pixelWidth:\s*(\d+)/.exec(info.stdout)?.[1]) || 0;
  const height = Number(/pixelHeight:\s*(\d+)/.exec(info.stdout)?.[1]) || 0;
  return { data: bytes.toString('base64'), mimeType: 'image/jpeg', width, height };
}


const GRID_W = 32;
const GRID_H = 20;

/// Coarse brightness grid of a screenshot. Small animations (a pulsing dot, a
/// blinking caret, a clock) barely move it, while navigating or opening a window
/// changes many cells — that is what tells "the screen really changed".
export function sceneSignature(bytes) {
  try {
    const png = PNG.sync.read(bytes);
    const sig = new Array(GRID_W * GRID_H).fill(0);
    const cellW = png.width / GRID_W;
    const cellH = png.height / GRID_H;
    for (let gy = 0; gy < GRID_H; gy += 1) {
      for (let gx = 0; gx < GRID_W; gx += 1) {
        const x0 = Math.min(png.width - 1, Math.floor(gx * cellW));
        const x1 = Math.max(x0 + 1, Math.min(png.width, Math.floor((gx + 1) * cellW)));
        const y0 = Math.min(png.height - 1, Math.floor(gy * cellH));
        const y1 = Math.max(y0 + 1, Math.min(png.height, Math.floor((gy + 1) * cellH)));
        const stepX = Math.max(1, Math.floor((x1 - x0) / 6));
        const stepY = Math.max(1, Math.floor((y1 - y0) / 6));
        let sum = 0;
        let n = 0;
        for (let y = y0; y < y1; y += stepY) {
          for (let x = x0; x < x1; x += stepX) {
            const i = (y * png.width + x) * 4;
            sum += 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
            n += 1;
          }
        }
        sig[gy * GRID_W + gx] = n ? sum / n : 0;
      }
    }
    return sig;
  } catch {
    return null;
  }
}

export function sceneChange(a, b) {
  if (!a || !b) return { ratio: 1, rect: null };
  if (a.hash && b.hash && a.hash === b.hash) return { ratio: 0, rect: null };
  const sa = a.signature;
  const sb = b.signature;
  if (!Array.isArray(sa) || !Array.isArray(sb) || sa.length !== sb.length || !sa.length) {
    return { ratio: 1, rect: null };
  }
  let changed = 0;
  let minX = GRID_W;
  let minY = GRID_H;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < sa.length; i += 1) {
    if (Math.abs(sa[i] - sb[i]) > 12) {
      changed += 1;
      const gx = i % GRID_W;
      const gy = Math.floor(i / GRID_W);
      if (gx < minX) minX = gx;
      if (gx > maxX) maxX = gx;
      if (gy < minY) minY = gy;
      if (gy > maxY) maxY = gy;
    }
  }
  const rect = changed ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null;
  return { ratio: changed / sa.length, rect };
}

export function sceneChangeRatio(a, b) {
  return sceneChange(a, b).ratio;
}

export function sameScene(a, b) {
  if (!a || !b) return false;
  if (a.hash && b.hash && a.hash === b.hash) return true;
  return sceneChangeRatio(a, b) < 0.03;
}
