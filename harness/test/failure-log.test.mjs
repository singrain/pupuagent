import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordFailure } from '../failure-log.mjs';
import { Companion, friendlyError } from '../agent/companion.mjs';
import { runDrafts } from '../agent/pi-engine.mjs';

test('a failed request leaves one line with the status, phase and model', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-log-'));
  const error = Object.assign(new Error('502 Bad Gateway'), { status: 502 });
  await recordFailure(root, { phase: 'chat', error, config: { model: 'deepseek-v4.1-flash', endpoint: 'opencode.ai' } });
  const files = (await readdir(join(root, 'logs'))).filter(name => name.endsWith('.log'));
  assert.equal(files.length, 1);
  const [entry] = (await readFile(join(root, 'logs', files[0]), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(entry.status, 502);
  assert.equal(entry.phase, 'chat');
  assert.equal(entry.model, 'deepseek-v4.1-flash');
  assert.match(entry.message, /502 Bad Gateway/);
});

test('logging never breaks the answer, even with no root or a broken path', async () => {
  await recordFailure(null, { phase: 'chat', error: new Error('x') });
  const file = await mkdtemp(join(tmpdir(), 'pupu-log-file-'));
  // Occupy the directory path with a file: mkdir must fail and be swallowed quietly.
  const blocked = join(file, 'logs');
  await writeFile(blocked, 'not a directory');
  await recordFailure(file, { phase: 'chat', error: new Error('x') });
});

test('the fallback message carries the status code when there is one', () => {
  const withStatus = friendlyError(Object.assign(new Error('boom'), { status: 502 }));
  assert.match(withStatus, /HTTP 502/);
  const withoutStatus = friendlyError(new Error('boom'));
  assert.doesNotMatch(withoutStatus, /HTTP/);
});

test('a failed turn leaves a log line and shows the status to the user', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-chat-log-'));
  const store = { root, config: { model: 'deepseek-v4.1-flash', endpoint: 'opencode.ai' }, memoryWarnings: [], recoveries: [] };
  const engine = { run: async () => { throw Object.assign(new Error('504 Gateway Timeout'), { status: 504 }); }, lastRunCompleted: false };
  const companion = new Companion(store, engine);
  companion.key = 'fixture-key';
  const view = await companion.send('你好');
  assert.match(view.text, /HTTP 504/);
  const files = (await readdir(join(root, 'logs'))).filter(name => name.endsWith('.log'));
  const [entry] = (await readFile(join(root, 'logs', files[0]), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(entry.phase, 'chat');
  assert.equal(entry.status, 504);
});

test('the turn that already ran commands records why it stopped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-log-interrupt-'));
  // Input shape for ran commands then crashed: a bare error; after writing at
  // least category, command count and model show.
  const error = new Error('REQUEST_FAILED');
  await recordFailure(root, { phase: 'chat', error, timedOut: false, commands: 3, interruption: 'MODEL_ERROR', config: { model: 'm-1' } });
  const files = (await readdir(join(root, 'logs'))).filter(name => name.endsWith('.log'));
  const entry = JSON.parse((await readFile(join(root, 'logs', files[0]), 'utf8')).trim());
  assert.equal(entry.interruption, 'MODEL_ERROR');
  assert.equal(entry.commands, 3);
  assert.equal(entry.model, 'm-1');
  assert.equal(entry.phase, 'chat');
});

test('a key inside the error message never reaches the log', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-log-secret-'));
  // A connect failure's message often carries the key just typed.
  const error = new Error('401 Unauthorized for key sk-invalid-should-not-appear-1234');
  await recordFailure(root, { phase: 'setup', error, config: { model: 'm' } });
  const files = (await readdir(join(root, 'logs'))).filter(name => name.endsWith('.log'));
  const text = await readFile(join(root, 'logs', files[0]), 'utf8');
  assert.doesNotMatch(text, /sk-invalid-should-not-appear/);
  assert.match(text, /\[redacted\]/);
});

test('a failed think draft reports its round without killing the sentence', async () => {
  const failures = [];
  const notices = [];
  const drafts = await runDrafts({
    rounds: 3,
    onFailure: entry => failures.push(entry),
    onNotice: text => notices.push(text),
    draft: async ({ round }) => {
      if (round === 2) throw Object.assign(new Error('429 rate limit'), { status: 429 });
      return `第${round}轮草稿`;
    },
  });
  assert.deepEqual(drafts, ['第1轮草稿']);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].round, 2);
  assert.equal(failures[0].total, 3);
  assert.equal(failures[0].error.status, 429);
  assert.match(notices[0], /第 2 轮思考没跑通/);
});
