import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FileAccess } from '../store/files.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { writeJson } from '../store.mjs';
async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-capabilities-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'app'), files = join(root, 'files'); await mkdir(app); await mkdir(files);
  return { root, app, files };
}
test('PI file definitions read, write, edit, list, search and move within authorization', async t => {
  const { root, app, files } = await area(t);
  const access = new FileAccess(app); await access.setRoots([files]);
  const tools = Object.fromEntries(access.tools().map(tool => [tool.name, tool]));
  const run = (name, args) => tools[name].execute('test', args, new AbortController().signal);
  await run('file_write', { path: 'note.txt', content: 'Hello Pupu' });
  assert.equal(await readFile(join(files, 'note.txt'), 'utf8'), 'Hello Pupu');
  await run('file_edit', { path: 'note.txt', edits: [{ oldText: 'Hello', newText: 'Hi' }] });
  assert.ok((await run('file_read', { path: 'note.txt' })).content[0].text.includes('Hi Pupu'));
  assert.ok((await run('file_ls', {})).content[0].text.includes('note.txt'));
  assert.ok((await run('file_search', { query: 'Pupu', content: true })).content[0].text.includes('note.txt'));
  await run('file_move', { from: 'note.txt', to: 'renamed.txt' });
  assert.equal(await readFile(join(files, 'renamed.txt'), 'utf8'), 'Hi Pupu');
  await writeFile(join(root, 'outside.txt'), 'outside');
  await symlink(join(root, 'outside.txt'), join(files, 'outside-link'));
  await assert.rejects(run('file_read', { path: '../outside.txt' }));
  await assert.rejects(run('file_write', { path: 'outside-link', content: 'bad' }));
  await assert.rejects(run('file_write', { path: app + '/memory.json', content: 'bad' }));
  assert.equal(await readFile(join(root, 'outside.txt'), 'utf8'), 'outside');
});
test('persisted reminder fires once after restart; unacknowledged notice is replayable', async t => {
  const { app } = await area(t); let now = Date.parse('2026-10-14T08:00:00Z'); const notices = [];
  const first = new Scheduler(app, { now: () => now }); await first.init();
  await first.create({ kind: 'reminder', title: 'Drink', text: 'Drink water', dueAt: new Date(now + 1000).toISOString() });
  const next = new Scheduler(app, { now: () => now, notify: n => notices.push(n), execute: () => { throw new Error('reminders must not use model'); } });
  await next.init(); now += 2000; await next.runDue(); await next.runDue();
  assert.equal(notices.length, 1); assert.equal(next.tasks[0].status, 'completed');
  const again = new Scheduler(app, { now: () => now }); await again.init();
  assert.equal(again.events.length, 1); await again.ack(again.events[0].id);
  const acknowledged = new Scheduler(app, { now: () => now }); await acknowledged.init(); assert.equal(acknowledged.events.length, 0);
});
test('only successful actions notify; repeating jobs skip missed intervals', async t => {
  const { app } = await area(t); let now = Date.parse('2026-10-14T08:00:00Z'); let calls = 0; const notices = [];
  const scheduler = new Scheduler(app, { now: () => now, execute: async () => { calls++; return 'created note.txt'; }, notify: n => notices.push(n) });
  await scheduler.init(); await scheduler.create({ kind: 'action', title: 'Create note', text: 'create note', dueAt: new Date(now + 1000).toISOString(), repeatMinutes: 1 });
  now += 185000; await scheduler.runDue();
  assert.equal(calls, 1); assert.ok(notices[0].text.includes('created note.txt')); assert.ok(Date.parse(scheduler.tasks[0].dueAt) > now);
  scheduler.execute = async () => { throw new Error('failed'); };
  now = Date.parse(scheduler.tasks[0].dueAt) + 1; await scheduler.runDue();
  assert.equal(notices.length, 1); assert.equal(scheduler.tasks[0].history[0].status, 'failed'); assert.equal(scheduler.tasks[0].lastRunStatus, 'failed');
});
test('interrupted action is not duplicated and interrupted reminder can recover', async t => {
  const { app } = await area(t);
  const dueAt = '2026-10-14T08:00:00Z';
  await writeJson(join(app, 'tasks.json'), { events: [], tasks: [
    { id: 'action', kind: 'action', title: 'Action', status: 'running', dueAt },
    { id: 'reminder', kind: 'reminder', title: 'Reminder', text: 'remind', status: 'running', dueAt },
  ] });
  let calls = 0;
  const scheduler = new Scheduler(app, { now: () => Date.parse(dueAt) + 1, execute: async () => calls++ });
  await scheduler.init(); await scheduler.runDue();
  assert.equal(calls, 0); assert.equal(scheduler.tasks[0].status, 'failed'); assert.equal(scheduler.tasks[1].status, 'completed'); assert.equal(scheduler.events.length, 1);
});

test('parallel scheduling and cancellation persist without colliding temporary files', async t => {
  const { app } = await area(t);
  const now = Date.parse('2026-10-14T08:00:00Z');
  const scheduler = new Scheduler(app, { now: () => now }); await scheduler.init();
  const tasks = await Promise.all(Array.from({ length: 12 }, (_, index) => scheduler.create({
    kind: 'reminder', title: `QA ${index}`, text: 'test only', dueAt: new Date(now + 60000).toISOString(),
  })));
  await Promise.all(tasks.slice(0, 6).map(task => scheduler.cancel(task.id)));
  const restored = new Scheduler(app, { now: () => now }); await restored.init();
  assert.equal(restored.tasks.length, 12);
  assert.equal(restored.tasks.filter(task => task.status === 'cancelled').length, 6);
  assert.equal(restored.tasks.filter(task => task.status === 'pending').length, 6);
});


test('multiple roots allow cross-folder work while rejecting unauthorized siblings', async t => {
  const { root, app, files } = await area(t);
  const second = join(root, 'second'); await mkdir(second);
  const access = new FileAccess(app); await access.setRoots([files, second, files]);
  assert.deepEqual(access.roots, [files, second]);
  const tools = Object.fromEntries(access.tools().map(tool => [tool.name, tool]));
  const run = (name, args) => tools[name].execute('test', args, new AbortController().signal);
  await run('file_write', { path: 'first.txt', content: 'first root' });
  await run('file_write', { path: join(second, 'second.txt'), content: 'second root' });
  assert.ok((await run('file_read', { path: join(second, 'second.txt') })).content[0].text.includes('second root'));
  await run('file_move', { from: 'first.txt', to: join(second, 'moved.txt') });
  assert.equal(await readFile(join(second, 'moved.txt'), 'utf8'), 'first root');
  const outside = join(root, 'second-private'); await mkdir(outside);
  await assert.rejects(run('file_write', { path: join(outside, 'blocked.txt'), content: 'blocked' }));
  await access.setRoots([files]);
  await assert.rejects(access.guard(join(second, 'second.txt')));
});

test('PI context private cwd cannot redirect authorized relative file operations', async t => {
  const { app, files } = await area(t);
  const access = new FileAccess(app); await access.setRoots([files]);
  const tools = Object.fromEntries(access.tools().map(tool => [tool.name, tool]));
  const run = (name, args) => tools[name].execute('ctx', args, undefined, undefined, { cwd: app });
  await run('file_write', {path:'nested/example.dart',content:'void main() { print("before"); }'});
  await run('file_edit', {path:'nested/example.dart',edits:[{oldText:'before',newText:'after'}]});
  assert.match((await run('file_read', {path:'nested/example.dart'})).content[0].text, /after/);
  assert.match((await run('file_ls', {path:'nested'})).content[0].text, /example.dart/);
  assert.match(await readFile(join(files,'nested/example.dart'),'utf8'), /after/);
  await assert.rejects(run('file_write', {path:join(app,'denied.dart'),content:'denied'}));
});
