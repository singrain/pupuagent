// Launched by the native host only after its command confirmation. No provider key.
import { spawn } from 'node:child_process';
import { access, mkdir, realpath } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { userInfo } from 'node:os';
import { createPausableDeadline } from '../pausable-deadline.mjs';

// The execution timer of the command currently running in this worker. Set by
// executeCommand and reached only by the narrow lifecycle line on stdin, so the sleep
// pause cannot be used to influence what runs — just when its budget is counted.
let activeDeadline = null;
// A sleep frame can arrive before the command has created its deadline; remember it so a
// new worker inherits an already-sleeping machine instead of spending the budget.
let workerAsleep = false;

const CREDENTIAL_NAME = /(?:API_?KEY|ACCESS_KEY|KEY_ID|SECRET_KEY|PRIVATE_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$/i;
// Credentials must never reach a user-approved command. Names are filtered by shape
// because the intent is "no provider or cloud credentials"; an over-wide match is
// cheaper than a leaked key. Values are never inspected or logged.
export function scrubbedEnvironment(source) {
  const env = { ...source };
  for (const name of Object.keys(env)) if (CREDENTIAL_NAME.test(name)) delete env[name];
  return env;
}

// The host supplies current grants after approval. Never accept roots from the model.
// Keep command execution independent of App Sandbox, with no automatic unsandboxed fallback.
export function commandProfile(roots, protectedPaths) {
  const quote = value => JSON.stringify(value);
  const paths = values => values.map(value => `(subpath ${quote(value)})`).join(' ');
  return `(version 1)
(deny default)
(allow process-exec process-fork)
(allow signal (target same-sandbox))
(allow process-info* (target same-sandbox))
(allow file-read* sysctl-read)
(allow file-write* ${paths(roots)})
(allow file-write-data (literal "/dev/null"))
(allow network*)
(allow mach-lookup
 (global-name "com.apple.system.opendirectoryd.libinfo")
 (global-name "com.apple.system.configd")
 (global-name "com.apple.PowerManagement.control"))
(allow ipc-posix-sem)
(deny file-read* file-write* ${paths(protectedPaths)})`;
}

export async function executeCommand({ command, cwd, timeoutSeconds = 45, writableRoots = [cwd], protectedPaths = [], execution = 'sandbox' }, signal) {
  if (typeof command !== 'string' || !command.trim() || command.length > 8000 || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 600) throw new Error('命令参数不正确。');
  if (!['sandbox', 'host'].includes(execution)) throw new Error('命令执行方式不正确。');
  cwd = await realpath(cwd);
  if (process.platform !== 'darwin') throw new Error('命令执行目前只支持 macOS；未启动命令。');
  if (!Array.isArray(writableRoots) || !writableRoots.length || !Array.isArray(protectedPaths) ||
      [...writableRoots, ...protectedPaths].some(path => typeof path !== 'string' || !isAbsolute(path) || /[\x00-\x1f]/.test(path))) throw new Error('命令授权目录不正确。');
  const roots = await Promise.all(writableRoots.map(path => realpath(path)));
  if (!roots.some(root => cwd === root || cwd.startsWith(root + '/'))) throw new Error('命令工作目录不在当前授权内。');
  const home = userInfo().homedir;
  const privatePaths = ['.ssh', '.aws', '.azure', '.config/gcloud', '.codex', '.git-credentials', '.netrc',
    'Library/Keychains', 'Library/Containers/com.personalagent.pupu/Data/Library/Application Support/Pupu',
    'Library/Application Support/Pupu'].map(path => join(home, path));
  const protectedCanonical = await Promise.all([...privatePaths, ...protectedPaths].map(async path => {
    try { return await realpath(path); } catch { return path; }
  }));
  if (protectedCanonical.some(path => cwd === path || cwd.startsWith(path + '/'))) throw new Error('不能在受保护目录执行命令。');
  const profile = commandProfile(roots, protectedCanonical);
  const local = join(cwd, '.pupu-runtime');
  for (const dir of ['tmp', 'cache', 'pub-cache', 'npm-cache', 'home-config', 'home']) await mkdir(join(local, dir), { recursive: true });
  // Prefer installed developer tools; every descendant retains the command policy.
  const developerBins = [];
  for (const path of ['/Library/Developer/CommandLineTools/usr/bin', '/Applications/Xcode.app/Contents/Developer/usr/bin']) {
    try { await access(join(path, 'git')); developerBins.push(path); } catch {}
  }
  const projectBins = [];
  for (const path of [join(cwd, '.dev/flutter/bin'), join(cwd, '.fvm/flutter_sdk/bin')]) {
    try { await access(join(path, 'dart')); projectBins.push(path); } catch {}
  }
  const sandboxEnv = scrubbedEnvironment({ ...process.env, HOME: join(local, 'home'), CFFIXED_USER_HOME: join(local, 'home'), DART_SUPPRESS_ANALYTICS: 'true', FLUTTER_SUPPRESS_ANALYTICS: 'true', PATH: [...projectBins, ...developerBins, process.env.PATH || '/usr/bin:/bin'].join(':'), TMPDIR: join(local, 'tmp') + '/', XDG_CACHE_HOME: join(local, 'cache'), XDG_CONFIG_HOME: join(local, 'home-config'), PUB_CACHE: join(local, 'pub-cache'), npm_config_cache: join(local, 'npm-cache'), CLANG_MODULE_CACHE_PATH: join(local, 'cache/clang'), SWIFT_MODULE_CACHE_PATH: join(local, 'cache/swift'), PYTHONDONTWRITEBYTECODE: '1', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat' });
  return new Promise((resolve, reject) => {
    const hostEnv = scrubbedEnvironment({ ...process.env, HOME: home, CFFIXED_USER_HOME: home, PATH: sandboxEnv.PATH, XDG_CACHE_HOME: sandboxEnv.XDG_CACHE_HOME, PUB_CACHE: sandboxEnv.PUB_CACHE, npm_config_cache: sandboxEnv.npm_config_cache, CLANG_MODULE_CACHE_PATH: sandboxEnv.CLANG_MODULE_CACHE_PATH, SWIFT_MODULE_CACHE_PATH: sandboxEnv.SWIFT_MODULE_CACHE_PATH, TMPDIR: join(local, 'tmp') + '/' });
    const env = execution === 'host' ? hostEnv : sandboxEnv;
    const child = spawn(execution === 'host' ? '/bin/zsh' : '/usr/bin/sandbox-exec', execution === 'host' ? ['-f', '-c', command] : ['-p', profile, '/bin/zsh', '-f', '-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = Buffer.alloc(0), truncated = false, timedOut = false, cancelled = false;
    const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
    const abort = () => { cancelled = true; stop(); };
    const collect = bytes => {
      const remaining = 65536 - output.length;
      if (bytes.length > remaining) truncated = true;
      if (remaining > 0) output = Buffer.concat([output, bytes.subarray(0, remaining)]);
    };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    // The execution budget is pausable so a machine sleep does not consume it: the outer
    // layers can be paused all they like, but this is the timer that actually kills the
    // command. A single narrow channel (a lifecycle line on stdin) drives it, and it can
    // only pause or resume timing — it cannot carry a command or change authorisation.
    const deadline = createPausableDeadline({ onFire: () => { timedOut = true; stop(); } });
    deadline.arm(timeoutSeconds * 1000);
    activeDeadline = deadline;
    if (workerAsleep) deadline.pause();   // inherit a sleep that started before this command
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const cleanup = () => { activeDeadline = null; deadline.cancel(); signal?.removeEventListener('abort', abort); stop(); };
    child.on('error', error => { cleanup(); reject(error); });
    child.on('close', (exitCode, exitSignal) => {
      cleanup(); resolve({ cwd, exitCode, signal: exitSignal, output: output.toString('utf8'), truncated, timedOut, cancelled });
    });
  });
}

if (process.argv.includes('--host-worker')) {
  const controller = new AbortController();
  process.on('SIGTERM', () => controller.abort());
  process.on('SIGINT', () => controller.abort());
  // A lost host connection cancels descendants, including after app exit.
  let started = false;
  let input = '';
  process.stdin.setEncoding('utf8');
  // Consume the buffer line by line. Taking only the first line of each chunk left the
  // initial command line in the buffer, so every later chunk re-read that same line and
  // the control frames were discarded by the `started` guard. Handles several lines in
  // one chunk as well as a line split across chunks.
  process.stdin.on('data', chunk => {
    input += chunk;
    for (let index = input.indexOf('\n'); index !== -1; index = input.indexOf('\n')) {
      const line = input.slice(0, index);
      input = input.slice(index + 1);
      if (!line.trim()) continue;
      if (started) {
        // Afterwards only the narrow lifecycle frame is accepted: it moves the execution
        // timer and can neither start work nor carry a command or permission change.
        try {
          const phase = JSON.parse(line).lifecycle;
          if (phase === 'sleep') { workerAsleep = true; activeDeadline?.pause(); }
          else if (phase === 'wake') { workerAsleep = false; activeDeadline?.resume(); }
        } catch (_) { /* malformed control frame: ignored */ }
        continue;
      }
      started = true;
      // Exactly one initial payload, then only control frames. `line` — not a re-slice of
      // the buffer — so the command can never be taken from a later frame.
      Promise.resolve().then(() => executeCommand(JSON.parse(line), controller.signal))
        // Pipe writes can be asynchronous, especially after JSON escaping expands
        // the bounded command output. Exit only after the complete frame is flushed.
        .then(value => { process.stdout.write(JSON.stringify(value), () => process.exit(0)); })
        .catch(error => { process.stdout.write(JSON.stringify({ error: error.message }), () => process.exit(1)); });
    }
  });
  process.stdin.on('end', () => controller.abort());
}
