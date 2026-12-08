import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FileAccess } from '../store/files.mjs';

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-read-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'app'), files = join(root, 'files');
  await mkdir(app); await mkdir(files);
  const access = new FileAccess(app);
  await access.setRoots([files]);
  const tools = Object.fromEntries(access.tools().map(tool => [tool.name, tool]));
  return {
    files,
    run: (name, args) => tools[name].execute('test', args, new AbortController().signal),
  };
}

const lines = count => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join('\n');

test('a 2500-line file is read in one call instead of two', async t => {
  const { files, run } = await workspace(t);
  await writeFile(join(files, 'big.dart'), lines(2_500));
  const text = (await run('file_read', { path: 'big.dart' })).content[0].text;
  assert.match(text, /共 2500 行/);
  assert.match(text, /2500\|line 2500/);
  assert.ok(!text.includes('还有'), '一次读完就不该再劝它接着读');
});

test('a file past the limit says how much is left and where to continue', async t => {
  const { files, run } = await workspace(t);
  await writeFile(join(files, 'huge.dart'), lines(6_000));
  const first = (await run('file_read', { path: 'huge.dart' })).content[0].text;
  assert.match(first, /第 1–3000 行/);
  assert.match(first, /还有 3000 行，用 offset=3001 继续读/);
  const second = (await run('file_read', { path: 'huge.dart', offset: 3001 })).content[0].text;
  assert.match(second, /第 3001–6000 行/);
  assert.match(second, /6000\|line 6000/);
  assert.ok(!second.includes('还有'));
});

test('offset and limit pick an exact window instead of the head of the file', async t => {
  const { files, run } = await workspace(t);
  await writeFile(join(files, 'huge.dart'), lines(6_000));
  const text = (await run('file_read', { path: 'huge.dart', offset: 10, limit: 5 })).content[0].text;
  assert.match(text, /第 10–14 行/);
  assert.match(text, /14\|line 14/);
  assert.ok(!text.includes('line 15|'), 'limit 之外的行不能出现');
});
