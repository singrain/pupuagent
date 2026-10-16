import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NOTICE_MAX_AGE_DAYS, Scheduler, TASK_HISTORY_LIMIT } from '../scheduler.mjs';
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

test('the archive stays bounded and counts every entry it had to retire', async t => {
  const root = await area(t);
  const now = Date.parse('2026-10-16T04:00:00Z');
  // Seed an archive that is already over its cap, plus more finished tasks in the
  // live file than the live limit allows.
  const seeded = Array.from({ length: 5 }, (_, index) => finishedTask(`archived-${index}`, now - 90000 + index));
  await writeJson(join(root, 'tasks-archive.json'), { tasks: seeded, events: [], pruned: { tasks: 0, events: 0 } });
  const live = Array.from({ length: TASK_HISTORY_LIMIT + 2 }, (_, index) => finishedTask(`live-${index}`, now - 80000 + index));
  await writeJson(join(root, 'tasks.json'), { schemaVersion: 1, tasks: live, events: [] });

  const scheduler = new Scheduler(root, { now: () => now, archiveLimits: { tasks: 4, events: 2 } });
  await scheduler.init();

  const archive = await readJson(join(root, 'tasks-archive.json'), null);
  assert.equal(archive.tasks.length, 4, 'the archive respects its task cap');
  // 5 seeded + 2 newly archived = 7, capped at 4, so 3 were retired.
  assert.equal(archive.pruned.tasks, 3, 'retired entries are counted, never silent');
  assert.ok(archive.pruned.tasksAt, 'the prune time is recorded');
  assert.deepEqual(archive.tasks.map(task => task.id),
    [...seeded.map(task => task.id), ...live.slice(0, 2).map(task => task.id)].slice(-4),
    'the newest entries survive');
});

test('stale unread notices are archived instead of replaying at every launch', async t => {
  const root = await area(t);
  const now = Date.parse('2026-10-16T04:00:00Z');
  const day = 86400000;
  const notice = (id, ageDays) => ({ id, taskId: 't', kind: 'reminder', title: 't', text: 'n', createdAt: new Date(now - ageDays * day).toISOString() });
  await writeJson(join(root, 'tasks.json'), { schemaVersion: 1, tasks: [],
    events: [notice('ancient', 45), notice('just-past', NOTICE_MAX_AGE_DAYS + 1), notice('boundary', NOTICE_MAX_AGE_DAYS - 1), notice('fresh', 0)] });

  const scheduler = new Scheduler(root, { now: () => now });
  await scheduler.init();

  assert.deepEqual(scheduler.events.map(event => event.id).sort(), ['boundary', 'fresh'],
    'only notices inside the age window remain unread');
  const archive = await readJson(join(root, 'tasks-archive.json'), null);
  assert.deepEqual(archive.events.map(event => event.id).sort(), ['ancient', 'just-past'],
    'expired notices are archived rather than dropped');
});

test('archived tasks can be browsed with counts, and the default listing is unchanged', async t => {
  const root = await area(t);
  const now = Date.parse('2026-10-16T04:00:00Z');
  const archived = Array.from({ length: 6 }, (_, index) => finishedTask(`old-${index}`, now - 90000 + index));
  await writeJson(join(root, 'tasks-archive.json'), { tasks: archived, events: [], pruned: { tasks: 12, events: 3, tasksAt: '2026-10-15T00:00:00.000Z' } });
  const scheduler = new Scheduler(root, { now: () => now });
  await scheduler.init();
  await scheduler.create({ kind: 'reminder', title: '还活着的', text: 'test only', dueAt: new Date(now + 60000).toISOString() });

  const plain = await scheduler.listForAgent();
  assert.ok(Array.isArray(plain), 'without includeArchived the shape stays a plain list');
  assert.equal(plain.length, 1);

  const browsed = await scheduler.listForAgent({ includeArchived: true, limit: 2 });
  assert.equal(browsed.archived.tasks, 6);
  assert.equal(browsed.archived.pruned.tasks, 12, 'past retirements stay visible');
  assert.equal(browsed.archived.pruned.events, 3);
  assert.equal(browsed.archived.recent.length, 2, 'limit is honoured');
  assert.equal(browsed.archived.recent[0].id, 'old-5', 'most recent archived task comes first');
  assert.equal(browsed.active.length, 1);

  const clamped = await scheduler.listForAgent({ includeArchived: true, limit: 999 });
  assert.equal(clamped.archived.recent.length, 6, 'an over-large limit is clamped, not rejected');
});
