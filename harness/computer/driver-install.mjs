import { existsSync, rmSync, cpSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
const run = promisify(execFile);
const INSTALLED = '/Applications/CuaDriver.app';
// Screen Recording follows the process that captures, and macOS binds that grant to the executable's
// identity. A capture helper living inside pupu.app inherits pupu as its responsible process, so the
// grant dies with every ad-hoc rebuild. Installed at its own stable path it is its own responsible
// process: one grant, and pupu can be rebuilt forever after.
export async function ensureInstalledDriver(bundledAppPath, signal) {
  const wanted = await fingerprint(bundledAppPath, signal);
  if (existsSync(INSTALLED)) {
    const present = await fingerprint(INSTALLED, signal).catch(() => null);
    if (present && present.digest === wanted.digest) return INSTALLED;
    // A different build would keep answering for the identity that was granted, so replace it.
    rmSync(INSTALLED, { recursive: true, force: true });
  }
  try {
    cpSync(bundledAppPath, INSTALLED, { recursive: true, dereference: true });
  } catch (error) {
    // Unwritable /Applications is not fatal: the bundled copy still works for reads that do not
    // need capture, and the caller reports the missing grant instead of pretending it succeeded.
    return null;
  }
  return INSTALLED;
}
async function fingerprint(appPath, signal) {
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { signal, timeout: 20000 });
  const { stderr } = await run('/usr/bin/codesign', ['-dvv', appPath], { signal, timeout: 10000 });
  const team = /^TeamIdentifier=(\w+)$/m.exec(stderr)?.[1];
  if (!team) throw new Error('DESKTOP_RUNTIME_SIGNATURE');
  // `codesign -dvv` prints no CDHash for this bundle, so compare the executable itself: it is what
  // actually runs, and it changes whenever the packaged driver does.
  const binary = join(appPath, 'Contents/MacOS/cua-driver');
  const digest = createHash('sha256').update(readFileSync(binary)).digest('hex');
  return { digest, teamId: team };
}
