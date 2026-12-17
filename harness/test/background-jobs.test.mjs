import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BackgroundJobs } from '../live/background-jobs.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, ms = 1000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (check()) return;
    await wait(5);
  }
  throw new Error('waitFor timeout');
}

test('delegated background task runs in a background session, finishes and persists its summary', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-bg-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  let release;
  const engine = {
    async run(config, key, message, onDelta, probe, options) {
      calls.push({ config, key, message, options });
      return await new Promise(resolve => { release = resolve; });
    },
  };
  const events = [];
  const finished = [];
  const jobs = new BackgroundJobs(root, {
    engine,
    getModel: () => ({ config: { model: 'main-model' }, key: 'main-key' }),
    emit: event => events.push(event),
    onFinish: job => finished.push(job),
  });
  await jobs.init();
  const job = await jobs.delegate('整理下载文件夹', { expect: '一份清单' });
  await waitFor(() => calls.length === 1);
  assert.equal(calls[0].options.background, true);
  assert.equal(calls[0].options.backgroundTaskId, job.id);
  assert.match(calls[0].message, /整理下载文件夹/);
  assert.match(calls[0].message, /一份清单/);
  assert.equal(events[0].action, 'delegated');
  assert.equal(jobs.list()[0].status, 'running');
  release('已经整理好了，共 12 个文件。');
  await waitFor(() => finished.length === 1);
  assert.equal(jobs.list()[0].status, 'completed');
  assert.match(jobs.list()[0].summary, /整理好了/);

  const saved = JSON.parse(await readFile(join(root, 'background-jobs.json'), 'utf8'));
  assert.equal(saved[0].summary, '已经整理好了，共 12 个文件。');
  const reopened = new BackgroundJobs(root, { engine: { async run() {} } });
  await reopened.init();
  assert.equal(reopened.list()[0].status, 'completed');
  assert.equal(reopened.list()[0].summary, '已经整理好了，共 12 个文件。');
});

test('background jobs queue, accept extra requirements while running, and can be cancelled', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-bg-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const steered = [];
  let activeReject = null;
  const engine = {
    async run(config, key, message, onDelta, probe, options) {
      calls.push({ message, options });
      await new Promise((resolve, reject) => { activeReject = reject; });
    },
    steer(text) { steered.push(text); return { accepted: true }; },
    async abort() { activeReject?.(new Error('REQUEST_ABORTED')); },
  };
  const finished = [];
  const jobs = new BackgroundJobs(root, {
    engine, getModel: () => ({ config: { model: 'm' }, key: 'k' }),
    emit: () => {}, onFinish: job => finished.push(job),
  });
  await jobs.init();
  const first = await jobs.delegate('第一个任务');
  await waitFor(() => calls.length === 1);
  const second = await jobs.delegate('第二个任务');
  assert.equal(jobs.list().find(job => job.id === second.id).status, 'queued');
  assert.equal((await jobs.append(second.id, '只看图片')).ok, true);
  assert.equal((await jobs.cancel(second.id)).ok, true);
  assert.equal(jobs.list().find(job => job.id === second.id).status, 'cancelled');
  assert.equal((await jobs.append(first.id, '再加一句')).ok, true);
  assert.deepEqual(steered, ['再加一句']);
  assert.equal((await jobs.cancel(first.id)).ok, true);
  await waitFor(() => jobs.list().find(job => job.id === first.id).status === 'cancelled');
  await waitFor(() => !jobs.currentJobId);
  await wait(20);
  assert.equal(finished.length, 0, 'cancelled jobs are not announced as finished');
  assert.equal(calls.length, 1, 'the cancelled queued job never started');
  assert.equal((await jobs.append(first.id, '太晚了')).reason, 'FINISHED');
  assert.equal((await jobs.cancel('bg-missing')).reason, 'NOT_FOUND');
});

test('unfinished background jobs from a previous launch are marked failed, not left running', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-bg-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'background-jobs.json'), JSON.stringify([
    { id: 'bg-old', task: '旧任务', status: 'running', createdAt: 1 },
    { id: 'bg-done', task: '完成的任务', status: 'completed', summary: '结果' },
  ]));
  const jobs = new BackgroundJobs(root, { engine: { async run() {} }, now: () => 99 });
  await jobs.init();
  const old = jobs.list().find(job => job.id === 'bg-old');
  assert.equal(old.status, 'failed');
  assert.match(old.error, /退出时/);
  assert.equal(jobs.list().find(job => job.id === 'bg-done').status, 'completed');
});
