import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NOTICE_MAX_AGE_DAYS, Scheduler, TASK_HISTORY_LIMIT } from '../scheduler/scheduler.mjs';
import { readJson, writeJson } from '../store.mjs';

async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-archive-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const finishedTask = (id, at) => ({
  id, kind: 'reminder', title: `任务 ${id}`, text: 'test only',
  dueAt: new Date(at).toISOString(), repeatMinutes: null, status: 'completed',
  result: 'done', createdAt: new Date(at).toISOString(),
});
const notice = (id, at) => ({
  id, taskId: 't', kind: 'reminder', title: 't', text: 'n', createdAt: new Date(at).toISOString(),
});

test('the archive is lossless and browsing reports counts without any retirement', async t => {
  const root = await area(t);
  const now = Date.parse('2026-10-16T04:00:00Z');
  const tasks = Array.from({ length: TASK_HISTORY_LIMIT + 4 }, (_, index) => finishedTask(`t${index}`, now - 90000 + index));
  await writeJson(join(root, 'tasks.json'), { schemaVersion: 1, tasks, events: [] });

  const scheduler = new Scheduler(root, { now: () => now });
  await scheduler.init();
  assert.equal(scheduler.tasks.length, TASK_HISTORY_LIMIT, 'the live file keeps only its own limit');
  const archive = await readJson(join(root, 'tasks-archive.json'), null);
  assert.equal(archive.tasks.length, 4, 'everything that moved is kept');
  assert.equal(archive.pruned, undefined, 'nothing is retired, so nothing needs counting');

  const plain = await scheduler.listForAgent();
  assert.ok(Array.isArray(plain), 'without includeArchived the shape stays a plain list');
  const browsed = await scheduler.listForAgent({ includeArchived: true, limit: 2 });
  assert.equal(browsed.archived.tasks, 4);
  assert.equal(browsed.archived.events, 0);
  assert.equal(browsed.archived.recent.length, 2, 'limit is honoured');
  assert.equal(browsed.archived.recent[0].id, 't3', 'most recently archived first');
  assert.equal(browsed.active.length, TASK_HISTORY_LIMIT);
  const clamped = await scheduler.listForAgent({ includeArchived: true, limit: 999 });
  assert.equal(clamped.archived.recent.length, 4, 'an over-large limit is clamped, not rejected');
});

test('stale unread notices are archived rather than replayed at every launch', async t => {
  const root = await area(t);
  const now = Date.parse('2026-10-16T04:00:00Z');
  const day = 86400000;
  await writeJson(join(root, 'tasks.json'), { schemaVersion: 1, tasks: [],
    events: [notice('ancient', now - 45 * day), notice('just-past', now - (NOTICE_MAX_AGE_DAYS + 1) * day),
      notice('boundary', now - (NOTICE_MAX_AGE_DAYS - 1) * day), notice('fresh', now)] });

  const scheduler = new Scheduler(root, { now: () => now });
  await scheduler.init();
  assert.deepEqual(scheduler.events.map(event => event.id).sort(), ['boundary', 'fresh'],
    'only notices inside the age window stay unread');
  const archive = await readJson(join(root, 'tasks-archive.json'), null);
  assert.deepEqual(archive.events.map(event => event.id).sort(), ['ancient', 'just-past'],
    'expired notices are kept in the archive, not dropped');
});

test('a crash between the archive and live writes neither duplicates nor loses records', async t => {
  const root = await area(t);
  const now = Date.parse('2026-10-16T04:00:00Z');
  const tasks = Array.from({ length: TASK_HISTORY_LIMIT + 5 }, (_, index) => finishedTask(`t${index}`, now - 90000 + index));
  await writeJson(join(root, 'tasks.json'), { schemaVersion: 1, tasks, events: [] });
  const first = new Scheduler(root, { now: () => now });
  await first.init();
  const before = await readJson(join(root, 'tasks-archive.json'), null);
  assert.equal(before.tasks.length, 5);

  // The archive write landed but the live write did not: the same batch comes back.
  await writeJson(join(root, 'tasks.json'), { schemaVersion: 1, tasks, events: [] });
  const second = new Scheduler(root, { now: () => now });
  await second.init();
  const after = await readJson(join(root, 'tasks-archive.json'), null);
  assert.deepEqual(after.tasks.map(task => task.id), before.tasks.map(task => task.id), 'no duplicates');
  assert.equal(after.tasks.length, 5, 'nothing lost and nothing added');
  assert.equal((await readJson(join(root, 'tasks.json'), null)).tasks.length, TASK_HISTORY_LIMIT,
    'the live file converges below its limit');
});

test('a live write that keeps failing cannot lose or duplicate archived tasks', async t => {
  const root = await area(t);
  const now = Date.parse('2026-10-16T04:00:00Z');
  const tasks = Array.from({ length: TASK_HISTORY_LIMIT + 5 }, (_, index) => finishedTask(`t${index}`, now - 90000 + index));
  await writeJson(join(root, 'tasks.json'), { schemaVersion: 1, tasks, events: [] });
  // Obstruct only the live-file backup write, which produces a real EISDIR while the
  // archive write still commits. This is the reviewer's injection.
  await mkdir(join(root, 'tasks.json.bak.tmp'));

  const scheduler = new Scheduler(root, { now: () => now });
  await assert.rejects(scheduler.init(), { code: 'EISDIR' });
  const archived = await readJson(join(root, 'tasks-archive.json'), null);
  assert.equal(archived.tasks.length, 5, 'the archive committed before the live write failed');
  assert.equal((await readJson(join(root, 'tasks.json'), null)).tasks.length, TASK_HISTORY_LIMIT + 5,
    'the live file on disk is untouched');

  // The same instance saves again while the fault is still present.
  await assert.rejects(scheduler.save(), { code: 'EISDIR' });
  const retried = await readJson(join(root, 'tasks-archive.json'), null);
  assert.equal(retried.tasks.length, 5, 'a failed retry adds nothing and removes nothing');
  assert.equal(new Set(retried.tasks.map(task => task.id)).size, 5, 'and duplicates nothing');

  // Clear the fault and restart: the records that moved are there exactly once.
  await rm(join(root, 'tasks.json.bak.tmp'), { recursive: true, force: true });
  const restarted = new Scheduler(root, { now: () => now });
  await restarted.init();
  const after = await readJson(join(root, 'tasks-archive.json'), null);
  assert.deepEqual(after.tasks.map(task => task.id).sort(), ['t0', 't1', 't2', 't3', 't4'],
    'exactly the moved records, once each');
  assert.equal((await readJson(join(root, 'tasks.json'), null)).tasks.length, TASK_HISTORY_LIMIT,
    'the live file converges below its limit');
});

test('a live write that keeps failing cannot lose or duplicate archived notices', async t => {
  const root = await area(t);
  const now = Date.parse('2026-10-16T04:00:00Z');
  const day = 86400000;
  await writeJson(join(root, 'tasks.json'), { schemaVersion: 1, tasks: [],
    events: [notice('old-a', now - 40 * day), notice('old-b', now - 41 * day), notice('fresh', now)] });
  await mkdir(join(root, 'tasks.json.bak.tmp'));

  const scheduler = new Scheduler(root, { now: () => now });
  await assert.rejects(scheduler.init(), { code: 'EISDIR' });
  const archived = await readJson(join(root, 'tasks-archive.json'), null);
  assert.deepEqual(archived.events.map(event => event.id).sort(), ['old-a', 'old-b'],
    'expired notices reached the archive');
  assert.equal((await readJson(join(root, 'tasks.json'), null)).events.length, 3, 'the live file is untouched');

  await assert.rejects(scheduler.save(), { code: 'EISDIR' });
  const retried = await readJson(join(root, 'tasks-archive.json'), null);
  assert.equal(retried.events.length, 2, 'a failed retry neither duplicates nor drops notices');

  await rm(join(root, 'tasks.json.bak.tmp'), { recursive: true, force: true });
  const restarted = new Scheduler(root, { now: () => now });
  await restarted.init();
  const after = await readJson(join(root, 'tasks-archive.json'), null);
  assert.deepEqual(after.events.map(event => event.id).sort(), ['old-a', 'old-b']);
  assert.deepEqual((await readJson(join(root, 'tasks.json'), null)).events.map(event => event.id), ['fresh'],
    'only the current notice stays unread');
});
