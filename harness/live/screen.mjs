import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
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
    try {
      const converted = await this.screenshotToJpeg(png, { maxEdge: this.maxEdge });
      data = converted.data;
      mimeType = converted.mimeType;
      width = converted.width;
      height = converted.height;
    } catch {
      // Fall back to the original PNG if conversion is unavailable.
      const bytes = await readFile(png);
      data = bytes.toString('base64');
      mimeType = 'image/png';
    } finally {
      await rm(png, { force: true }).catch(() => {});
    }
    const hash = createHash('sha1').update(data).digest('hex');
    const frame = {
      seq, data, mimeType, width, height, fullWidth, fullHeight,
      capturedAt: Date.now(), hash,
      scaleFactor: Number(structured.scale_factor) || 1,
      changed: this.latestFrame ? hash !== this.latestFrame.hash : true,
      matterHash: matterHash ?? hash,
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
        max_depth: 10, max_elements: maxElements, timeout_ms: 1500, tree_format: 'markdown',
      }, signal);
      if (!raw || raw.isError) return null;
      const structured = raw.structuredContent || {};
      const text = typeof structured.tree_markdown === 'string'
        ? structured.tree_markdown
        : (raw.content || []).filter(block => block?.type === 'text').map(block => block.text).join('\n');
      return {
        text: String(text || '').trim(),
        elements: Array.isArray(structured.elements) ? structured.elements : [],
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
