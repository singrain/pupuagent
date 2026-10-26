// TEMPORARY investigation only. Remove this module, its call sites and its file
// after the desktop window failure is diagnosed and fixed. Never enable by default.
import { mkdir, open, writeFile, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';

export const diagnosticLimits = { records: 32, bytes: 65536, entryBytes: 4096, windows: 12 };
const queues = new Map();
const phases = new Set(['read_listed', 'read_failed', 'control_listed', 'control_failed', 'catalog_listed', 'catalog_failed']);
const stages = new Set(['authorize', 'driver_start', 'permissions', 'list_windows', 'select_window', 'read_window', 'host_validate', 'confirm', 'dispatched']);
const codes = new Set(['UNCLASSIFIED', 'COMPONENT_ERROR', 'DESKTOP_WINDOW_AMBIGUOUS', 'DESKTOP_NO_READABLE_WINDOW', 'DESKTOP_APP_NOT_RUNNING', 'DESKTOP_WINDOW_NOT_APPROVED', 'DESKTOP_TARGET_MISMATCH', 'DESKTOP_DRIVER_START_FAILED', 'DESKTOP_RUNTIME_CHANGED', 'DESKTOP_RUNTIME_SIGNATURE', 'DESKTOP_RUNTIME_PATH', 'DESKTOP_ARGUMENT_DENIED', 'DESKTOP_NOT_CONNECTED', 'DESKTOP_BUSY', 'desktop_denied', 'desktop_cancelled', 'EACCES', 'EPERM', 'ENOENT', 'ETIMEDOUT', 'ABORT_ERR', 'USER_DECLINED', 'REQUEST_ABORTED']);
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
function windowMetadata(item) {
  const result = { pid: number(item?.pid), window_id: number(item?.window_id), hasTitle: typeof item?.title === 'string' && !!item.title.trim() };
  for (const key of ['visible', 'is_visible', 'is_on_screen', 'isOnScreen', 'on_current_space', 'minimized']) {
    if (typeof item?.[key] === 'boolean') result[key] = item[key];
  }
  for (const key of ['layer', 'width', 'height']) {
    if (number(item?.[key]) !== undefined) result[key] = item[key];
  }
  for (const key of ['bounds', 'frame', 'size']) {
    const size = item?.[key];
    if (number(size?.width) !== undefined || number(size?.height) !== undefined) result[key] = { width: number(size.width), height: number(size.height) };
  }
  return result;
}
function errorCode(error) {
  let code = 'UNCLASSIFIED';
  const seen = new Set();
  for (let item = error; item && !seen.has(item) && seen.size < 8; item = item.cause) {
    seen.add(item);
    if (codes.has(item.code)) code = item.code;
    else if (codes.has(item.message)) code = item.message;
  }
  return code;
}

// Opt-in is read at each call: disabling means no directory creation or file access.
// Callers never await this; failures cannot change the desktop operation's outcome.
export function temporaryDesktopDiagnostic(root, { phase, stage, pid, windows, error, dispatched } = {}) {
  if (process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS !== '1' || !phases.has(phase)) return Promise.resolve();
  const state = queues.get(root) || { tail: Promise.resolve(), pending: 0 };
  if (state.pending >= diagnosticLimits.records) return Promise.resolve();
  const list = Array.isArray(windows) ? windows : [];
  const entry = { time: Date.now(), phase, stage: stages.has(stage) ? stage : undefined,
    pid: number(pid), ...(Array.isArray(windows) ? { count: list.length, windows: list.slice(0, diagnosticLimits.windows).map(windowMetadata) } : {}),
    ...(error ? { errorCode: errorCode(error) } : {}),
    ...(typeof dispatched === 'boolean' ? { dispatched } : {}) };
  while (entry.windows?.length && Buffer.byteLength(JSON.stringify(entry)) > diagnosticLimits.entryBytes) entry.windows.pop();
  if (Buffer.byteLength(JSON.stringify(entry)) > diagnosticLimits.entryBytes) return Promise.resolve();
  state.pending++; queues.set(root, state);
  state.tail = state.tail.then(async () => {
    if (process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS !== '1') return;
    const path = join(root, 'temporary-desktop-diagnostics.json');
    let previous = [];
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        // Bound the read even if an existing file is corrupt or unexpectedly large.
        const info = await file.stat();
        if (info.isFile() && info.size <= diagnosticLimits.bytes) {
          const bytes = Buffer.alloc(diagnosticLimits.bytes + 1);
          const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
          if (bytesRead <= diagnosticLimits.bytes) previous = JSON.parse(bytes.subarray(0, bytesRead).toString());
        }
      } finally { await file.close(); }
    } catch { /* Missing or corrupt temporary diagnostics are replaced. */ }
    // Preserve only records created by this diagnostic writer, never foreign fields.
    const records = (Array.isArray(previous) ? previous : []).slice(-(diagnosticLimits.records - 1)).filter(row => phases.has(row?.phase)).map(row => ({
      time: number(row.time), phase: row.phase, stage: stages.has(row.stage) ? row.stage : undefined,
      pid: number(row.pid), count: number(row.count), windows: Array.isArray(row.windows) ? row.windows.slice(0, diagnosticLimits.windows).map(w => ({ ...windowMetadata(w), hasTitle: w.hasTitle === true })) : undefined,
      errorCode: codes.has(row.errorCode) ? row.errorCode : undefined, dispatched: typeof row.dispatched === 'boolean' ? row.dispatched : undefined,
    })).filter(row => Buffer.byteLength(JSON.stringify(row)) <= diagnosticLimits.entryBytes);
    records.push(entry);
    while (Buffer.byteLength(JSON.stringify(records)) > diagnosticLimits.bytes) records.shift();
    await mkdir(root, { recursive: true, mode: 0o700 });
    // One fixed temporary file: interrupted writes cannot accumulate crash leftovers.
    const temp = path + '.tmp';
    try {
      await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
      await writeFile(temp, JSON.stringify(records), { mode: 0o600, flag: 'wx' }); await rename(temp, path);
    }
    finally { await unlink(temp).catch(() => {}); }
  }).catch(() => {}).finally(() => {
    state.pending--;
    if (!state.pending && queues.get(root) === state) queues.delete(root);
  });
  return state.tail;
}
