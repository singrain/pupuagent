import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/// One desktop app owns one data directory and one local service. The app's
/// previous backend normally exits with its stdin pipe; if it is stuck (or was
/// orphaned by a crash), it may still hold the fixed local port. A new app is
/// proof that any older process for this data root is stale, so reclaim it
/// before starting the remote/boards listener.
const LOCK_FILE = 'harness.pid';

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function commandOf(pid) {
  if (process.platform === 'win32') return null;
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: 2000,
    });
  } catch {
    return null;
  }
}

function sameHarness(command, root) {
  return command.includes('pupu-harness/server.mjs') && command.includes(root);
}

export function releaseHarnessPid(root, pid = process.pid) {
  const path = join(root, LOCK_FILE);
  try {
    if (parseInt(readFileSync(path, 'utf8').trim(), 10) === pid) unlinkSync(path);
  } catch {
    // Already gone or unreadable; nothing to release.
  }
}

export async function claimHarnessProcess(root, options = {}) {
  const {
    pid = process.pid,
    read = readFileSync,
    write = writeFileSync,
    isAlive = alive,
    command = commandOf,
    kill = (target, signal) => process.kill(target, signal),
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
    register = true,
  } = options;
  const path = join(root, LOCK_FILE);
  let old = 0;
  try {
    old = parseInt(read(path, 'utf8').trim(), 10);
  } catch {
    // No previous lock.
  }
  if (Number.isInteger(old) && old > 0 && old !== pid && isAlive(old)) {
    const raw = command(old);
    // Never signal a reused PID or an unrelated process. On platforms where
    // the command cannot be read (e.g. Windows), leave it alone.
    if (raw && sameHarness(raw, root)) {
      try {
        kill(old, 'SIGTERM');
      } catch {
        // It may have exited between alive() and kill().
      }
      for (let i = 0; i < 3 && isAlive(old); i++) await wait(100);
      if (isAlive(old)) {
        try {
          kill(old, 'SIGKILL');
        } catch {
          // Best effort; port bind remains the final authority.
        }
        await wait(50);
      }
    }
  }
  write(path, String(pid));
  if (register) process.once('exit', () => releaseHarnessPid(root, pid));
  return path;
}
