import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, access, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CommandAccess } from '../commands.mjs';
import { executeCommand } from '../command-worker.mjs';
import { FileAccess } from '../files.mjs';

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
});
test('isolated code edit, test, commit and push to self-created local bare remote', async t => {
  const { cwd, base } = await area(t);
  const remote = join(base, 'remote.git');
  const run = command => executeCommand({ cwd, command, timeoutSeconds: 10 });
  let result = await run(`git init -q -b main && git init -q --bare '${remote}' && git config user.name 'Pupu Test' && git config user.email 'test@example.invalid' && git remote add origin '${remote}'`);
  assert.equal(result.exitCode, 0, result.output);
  result = await run("printf 'export const answer = 42;\\n' > answer.mjs && test -s answer.mjs && git add answer.mjs && git commit -qm 'test only' && git push -q -u origin main && git status --porcelain");
  assert.equal(result.exitCode, 0, result.output);
  assert.equal((await run('git ls-files')).output.trim(), 'answer.mjs'); // cache directory never committed
  assert.equal(await readFile(join(cwd, 'answer.mjs'), 'utf8'), 'export const answer = 42;\n');
  result = await run(`git --git-dir='${remote}' show main:answer.mjs`);
  assert.equal(result.exitCode, 0); assert.ok(result.output.includes('42'));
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
