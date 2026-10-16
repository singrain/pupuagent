// Launched by the native host only after its command confirmation. No provider key.
import { spawn } from 'node:child_process';
import { access, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

const CREDENTIAL_NAME = /(?:API_?KEY|ACCESS_KEY|KEY_ID|SECRET_KEY|PRIVATE_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$/i;
// Credentials must never reach a user-approved command. Names are filtered by shape
// because the intent is "no provider or cloud credentials"; an over-wide match is
// cheaper than a leaked key. Values are never inspected or logged.
export function scrubbedEnvironment(source) {
  const env = { ...source };
  for (const name of Object.keys(env)) if (CREDENTIAL_NAME.test(name)) delete env[name];
  return env;
}

export async function executeCommand({ command, cwd, timeoutSeconds = 45 }, signal) {
  if (typeof command !== 'string' || !command.trim() || command.length > 8000 || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 600) throw new Error('命令参数不正确。');
  cwd = await realpath(cwd);
  const local = join(cwd, '.pupu-runtime');
  for (const dir of ['tmp', 'cache', 'pub-cache', 'npm-cache', 'home-config', 'home']) await mkdir(join(local, dir), { recursive: true });
  // /usr/bin/git is an xcrun shim, and xcrun refuses App Sandbox.
  // Use installed developer binaries directly, retaining the inherited sandbox.
  const developerBins = [];
  for (const path of ['/Library/Developer/CommandLineTools/usr/bin', '/Applications/Xcode.app/Contents/Developer/usr/bin']) {
    try { await access(join(path, 'git')); developerBins.push(path); } catch {}
  }
  const projectBins = [];
  for (const path of [join(cwd, '.dev/flutter/bin'), join(cwd, '.fvm/flutter_sdk/bin')]) {
    try { await access(join(path, 'dart')); projectBins.push(path); } catch {}
  }
  const env = scrubbedEnvironment({ ...process.env, HOME: join(local, 'home'), CFFIXED_USER_HOME: join(local, 'home'), DART_SUPPRESS_ANALYTICS: 'true', FLUTTER_SUPPRESS_ANALYTICS: 'true', PATH: [...projectBins, ...developerBins, process.env.PATH || '/usr/bin:/bin'].join(':'), TMPDIR: join(local, 'tmp') + '/', XDG_CACHE_HOME: join(local, 'cache'), XDG_CONFIG_HOME: join(local, 'home-config'), PUB_CACHE: join(local, 'pub-cache'), npm_config_cache: join(local, 'npm-cache'), CLANG_MODULE_CACHE_PATH: join(local, 'cache/clang'), SWIFT_MODULE_CACHE_PATH: join(local, 'cache/swift'), PYTHONDONTWRITEBYTECODE: '1', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat' });
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/zsh', ['-f', '-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = Buffer.alloc(0), truncated = false, timedOut = false, cancelled = false;
    const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
    const abort = () => { cancelled = true; stop(); };
    const collect = bytes => {
      const remaining = 65536 - output.length;
      if (bytes.length > remaining) truncated = true;
      if (remaining > 0) output = Buffer.concat([output, bytes.subarray(0, remaining)]);
    };
    child.stdout.on('data', collect); child.stderr.on('data', collect);
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutSeconds * 1000);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); stop(); };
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
  process.stdin.on('data', chunk => {
    input += chunk;
    if (started || !input.includes('\n')) return;
    started = true;
    Promise.resolve().then(() => executeCommand(JSON.parse(input.split('\n')[0]), controller.signal))
      .then(value => { process.stdout.write(JSON.stringify(value)); process.exit(0); })
      .catch(error => { process.stdout.write(JSON.stringify({ error: error.message })); process.exit(1); });
  });
  process.stdin.on('end', () => controller.abort());
}
