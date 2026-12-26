import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, access, symlink, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CommandAccess } from '../tool/commands.mjs';
import { executeCommand } from '../tool/command-worker.mjs';
import { FileAccess } from '../store/files.mjs';

async function area(t) {
  const base = await mkdtemp(join(tmpdir(), 'pupu-command-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const cwd = join(base, 'project with spaces'), app = join(base, 'app');
  await mkdir(cwd); await mkdir(app);
  const files = new FileAccess(app); await files.setRoots([cwd]);
  return { cwd, app, base, files };
}
test('command tool validates current grants, then delegates approval; cancellation reaches host', async t => {
  const { cwd, app, files } = await area(t);
  let calls = [];
  const commands = new CommandAccess(files, async (method, args) => { calls.push({ method, args }); return { cancelled: true }; });
  const tool = commands.tools()[0];
  const args = { cwd, command: 'git status', reason: '检查项目' };
  assert.equal(JSON.parse((await tool.execute('1', args)).content[0].text).cancelled, true);
  assert.equal(calls[0].method, 'runCommand');
  await assert.rejects(tool.execute('2', { ...args, cwd: app }));
  await symlink(app, join(cwd, 'escape'));
  await assert.rejects(tool.execute('3', { ...args, cwd: join(cwd, 'escape') }));
  await files.setRoots([]); assert.equal(commands.tools().length, 0);
  await assert.rejects(tool.execute('4', args));
  assert.equal(calls.length, 1);
  await files.setRoots([cwd]);
  const controller = new AbortController();
  commands.host = async method => { calls.push({ method }); if (method === 'runCommand') { controller.abort(); return {}; } return true; };
  await assert.rejects(tool.execute('5', args, controller.signal), /取消/);
  assert.equal(calls.at(-1).method, 'cancelCommand');
  const duringLookup = new AbortController();
  const before = calls.length;
  files.stats = async () => {
    duringLookup.abort();
    return { isDirectory: () => true };
  };
  await assert.rejects(tool.execute('6', args, duringLookup.signal), /取消/);
  assert.equal(calls.length, before);
});
test('isolated code edit, test, commit and push to self-created local bare remote', async t => {
  const { cwd, base } = await area(t);
  const remote = join(base, 'remote.git');
  const run = command => executeCommand({ cwd, command, writableRoots: [base], timeoutSeconds: 10 });
  let result = await run(`git init -q -b main && git init -q --bare '${remote}' && git config user.name 'Pupu Test' && git config user.email 'test@example.invalid' && git remote add origin '${remote}'`);
  assert.equal(result.exitCode, 0, result.output);
  result = await run("printf 'export const answer = 42;\\n' > answer.mjs && test -s answer.mjs && git add answer.mjs && git commit -qm 'test only' && git push -q -u origin main && git status --porcelain");
  assert.equal(result.exitCode, 0, result.output);
  assert.equal((await run('git ls-files')).output.trim(), 'answer.mjs'); // cache directory never committed
  assert.equal(await readFile(join(cwd, 'answer.mjs'), 'utf8'), 'export const answer = 42;\n');
  result = await run(`git --git-dir='${remote}' show main:answer.mjs`);
  assert.equal(result.exitCode, 0); assert.ok(result.output.includes('42'));
});
test('credential-looking environment variables never reach a command', async t => {
  const { cwd } = await area(t);
  const { scrubbedEnvironment } = await import('../tool/command-worker.mjs');
  const secretNames = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'AWS_ACCESS_KEY_ID',
    'GITHUB_TOKEN', 'DB_PASSWORD', 'GOOGLE_APPLICATION_CREDENTIALS', 'DJANGO_SECRET_KEY', 'SSL_PRIVATE_KEY'];
  const source = { PATH: '/usr/bin', HOME: '/Users/example', npm_config_cache: '/tmp/c' };
  for (const name of secretNames) source[name] = 'placeholder';
  const env = scrubbedEnvironment(source);
  for (const name of secretNames) assert.equal(env[name], undefined, `${name} must not be passed through`);
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.HOME, '/Users/example');
  assert.equal(env.npm_config_cache, '/tmp/c');
  // End to end: a real command must not see them either.
  process.env.PUPU_TEST_AWS_SECRET_ACCESS_KEY = 'placeholder';
  try {
    const result = await executeCommand({ cwd, command: 'env | grep -c PUPU_TEST_AWS_SECRET_ACCESS_KEY || true', timeoutSeconds: 10 });
    assert.equal(result.output.trim(), '0');
  } finally { delete process.env.PUPU_TEST_AWS_SECRET_ACCESS_KEY; }
});

test('command output bounded, nonzero exits retained, timeout and abort stop descendants', async t => {
  const { cwd } = await area(t);
  let result = await executeCommand({ cwd, command: 'yes x | head -c 100000; exit 7' });
  assert.equal(result.exitCode, 7); assert.equal(result.truncated, true); assert.equal(Buffer.byteLength(result.output), 65536);
  result = await executeCommand({ cwd, command: 'sleep 3; touch should-not-exist', timeoutSeconds: 1 });
  assert.equal(result.timedOut, true);
  await assert.rejects(access(join(cwd, 'should-not-exist')));
  const controller = new AbortController();
  const pending = executeCommand({ cwd, command: 'sleep 3; touch also-not-exist' }, controller.signal);
  setTimeout(() => controller.abort(), 100);
  assert.equal((await pending).cancelled, true);
  await assert.rejects(access(join(cwd, 'also-not-exist')));
});

test('host worker flushes a large escaped result before exiting', async t => {
  const { cwd } = await area(t);
  const child = spawn(process.execPath,
    [fileURLToPath(new URL('../tool/command-worker.mjs', import.meta.url)), '--host-worker'],
    { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  child.stderr.resume();
  const chunks = [];
  // Leave the pipe unread briefly to exercise backpressure, as in the native host.
  const resume = setTimeout(() => child.stdout.on('data', data => chunks.push(data)), 150);
  t.after(() => clearTimeout(resume));
  child.stdin.write(JSON.stringify({ cwd, command: 'head -c 70000 /dev/zero', timeoutSeconds: 10 }) + '\n');
  const code = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error('worker did not finish')); }, 15000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('close', code => { clearTimeout(timeout); resolve(code); });
  });
  assert.equal(code, 0);
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert.equal(result.exitCode, 0);
  assert.equal(result.truncated, true);
  assert.equal(result.output, '\0'.repeat(65536));
});

test('external project Dart toolchain is discovered without bundling a runtime', async t => {
  const {cwd}=await area(t), bin=join(cwd,'.dev/flutter/bin'); await mkdir(bin,{recursive:true});
  await writeFile(join(bin,'dart'),'#!/bin/sh\nprintf "EXTERNAL_DART_FIXTURE\\n"\n'); await chmod(join(bin,'dart'),0o755);
  const result=await executeCommand({cwd,command:'command -v dart && dart --version'});
  assert.equal(result.exitCode,0,result.output); assert.ok(result.output.includes(bin)); assert.ok(result.output.includes('EXTERNAL_DART_FIXTURE'));
});


test('Seatbelt permits external tools and granted writes but denies sibling writes, symlink escapes and protected reads', async t => {
  const { cwd, app, base } = await area(t);
  const privateFile = join(app, 'private-fixture.txt');
  await writeFile(privateFile, 'PRIVATE_FIXTURE');
  await symlink(app, join(cwd, 'escape'));
  const run = command => executeCommand({ cwd, command, protectedPaths: [app] });
  assert.equal((await run('printf ok > allowed.txt')).exitCode, 0);
  const denied = await run(`printf bad > '${join(base, 'outside.txt')}'`);
  assert.notEqual(denied.exitCode, 0, denied.output);
  await assert.rejects(access(join(base, 'outside.txt')));
  assert.notEqual((await run('printf bad > escape/escaped.txt')).exitCode, 0);
  await assert.rejects(access(join(app, 'escaped.txt')));
  const read = await run(`cat '${privateFile}'`);
  assert.notEqual(read.exitCode, 0); assert.ok(!read.output.includes('PRIVATE_FIXTURE'));
  await assert.rejects(executeCommand({ cwd, command: 'true', writableRoots: [app] }), /授权/);
});

test('host mode is explicit; sandbox failure never retries and host retains cancellation', async t => {
  const { cwd, base } = await area(t);
  const target = join(base, 'outside-project.txt');
  const command = `printf fixture > '${target}'`;
  const denied = await executeCommand({ cwd, command });
  assert.notEqual(denied.exitCode, 0);
  await assert.rejects(access(target));
  const allowed = await executeCommand({ cwd, command, execution: 'host' });
  assert.equal(allowed.exitCode, 0, allowed.output);
  assert.equal(await readFile(target, 'utf8'), 'fixture');
  await assert.rejects(executeCommand({ cwd, command: 'touch bad-mode', execution: 'unknown' }), /执行方式/);
  await assert.rejects(access(join(cwd, 'bad-mode')));
  const controller = new AbortController();
  const pending = executeCommand({ cwd, command: 'sleep 3; touch host-not-run', execution: 'host' }, controller.signal);
  setTimeout(() => controller.abort(), 150);
  assert.equal((await pending).cancelled, true);
  await assert.rejects(access(join(cwd, 'host-not-run')));
  const timeout = await executeCommand({ cwd, command: 'sleep 3; touch host-timeout', execution: 'host', timeoutSeconds: 1 });
  assert.equal(timeout.timedOut, true);
  await assert.rejects(access(join(cwd, 'host-timeout')));
});

test('host request still passes through native approval with immutable command and cwd', async t => {
  const { cwd, files } = await area(t);
  const calls = [];
  const tool = new CommandAccess(files, async (method, args) => { calls.push({ method, args }); return { cancelled: true }; }).tools()[0];
  const args = { cwd, command: 'true', execution: 'host', reason: 'Fixture system service' };
  assert.equal(JSON.parse((await tool.execute('host', args)).content[0].text).cancelled, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'runCommand');
  assert.equal(calls[0].args.execution, 'host');
  assert.equal(calls[0].args.command, args.command);
  assert.equal(calls[0].args.cwd, cwd);
  await assert.rejects(tool.execute('invalid', { ...args, execution: 'other' }), /执行方式/);
  assert.equal(calls.length, 1);
});
