import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { CodexOutbox } from '../channels/codex-outbox.mjs';
import { scheduledCodexDelivery } from '../scheduler/scheduled-delivery.mjs';
const thread = '91678bf0-d97c-56e0-82aa-e399cd62e4fa';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-scheduled-reliable-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = Date.parse('2026-10-19T06:00:00Z');
  const outbox = new CodexOutbox(root); await outbox.bind(thread, 'bound-chat');
  const options = { now: () => clock, ...scheduledCodexDelivery(outbox), execute: () => { throw Error('model must not run'); } };
  const scheduler = new Scheduler(root, options); await scheduler.init();
  const create = () => scheduler.create({ kind: 'codex_notify', title: 'QA relay', text: 'PUBLIC FIXTURE: ready for review', dueAt: new Date(clock).toISOString() }, { sessionId: 'origin-chat' });
  return { root, outbox, options, scheduler, create, advance: ms => { clock += ms; } };
}
test('fixed-content scheduled Codex notification bypasses the model, pins route and reconciles receipt', async t => {
  const f = await fixture(t); const task = await f.create();
  await f.scheduler.runDue();
  assert.equal(task.status, 'completed'); assert.equal(task.delivery.status, 'queued');
  assert.match(task.result, /尚不代表已收到/);
  const receipts = await f.outbox.pending(thread); assert.equal(receipts.length, 1);
  assert.equal(receipts[0].taskId, task.id); assert.equal(receipts[0].sourceSessionId, 'origin-chat');
  assert.equal(receipts[0].sessionId, 'bound-chat'); assert.match(receipts[0].message, /^我是 Pupu。/);
  await f.outbox.ack(thread, receipts[0].id); await f.scheduler.runDue();
  assert.equal(task.delivery.status, 'received'); assert.match(task.result, /不代表验收通过/);
});
test('lost reply after enqueue retries the same persisted receipt once after restart without duplication', async t => {
  const f = await fixture(t); const task = await f.create();
  const deliver = f.scheduler.deliver;
  f.scheduler.deliver = async (...args) => { await deliver(...args); throw Error('Connection error'); };
  await f.scheduler.runDue();
  assert.equal(task.lastRunStatus, 'retrying'); assert.equal(task.attempts, 1);
  assert.equal(f.scheduler.events.length, 0); assert.equal((await f.outbox.pending(thread)).length, 1);
  const restarted = new Scheduler(f.root, f.options); await restarted.init();
  await restarted.runDue(); assert.equal(restarted.tasks[0].attempts, 1, 'backoff survives restart');
  f.advance(30000); await restarted.runDue();
  assert.equal(restarted.tasks[0].status, 'completed'); assert.equal(restarted.tasks[0].attempts, 2);
  assert.equal((await f.outbox.pending(thread)).length, 1);
});
test('a running deterministic delivery is restart-safe while uncertain general actions are not replayed', async t => {
  const f = await fixture(t); const task = await f.create();
  task.status = 'running'; await f.scheduler.save();
  const restarted = new Scheduler(f.root, f.options); await restarted.init(); await restarted.runDue();
  assert.equal(restarted.tasks[0].status, 'completed'); assert.equal((await f.outbox.pending(thread)).length, 1);
});
test('changed binding stops delivery instead of silently sending to a different thread', async t => {
  const f = await fixture(t); const task = await f.create();
  await f.outbox.bind('83c47130-39d0-5807-9dd9-4177f5ea70e0', 'other-chat');
  await f.scheduler.runDue(); assert.equal(task.status, 'failed'); assert.equal(task.lastError.code, 'ROUTE');
  assert.equal(task.attempts, 1); assert.equal(task.nextAttemptAt, undefined);
});
test('backoff is bounded, permission failures do not retry, and failed result hides raw provider secrets', async t => {
  const f = await fixture(t); const task = await f.create();
  f.scheduler.deliver = async () => { throw Error('Connection error secret-api-key'); };
  for (const delay of [0, 30000, 120000, 600000]) { f.advance(delay); await f.scheduler.runDue(); }
  assert.equal(task.status, 'failed'); assert.equal(task.attempts, 4); assert.equal(f.scheduler.events.length, 1);
  assert.ok(!(await readFile(f.scheduler.path, 'utf8')).includes('secret-api-key'));
  const denied = await f.create(); f.scheduler.deliver = async () => { throw Object.assign(Error('denied'), { code: 'EACCES' }); };
  await f.scheduler.runDue(); assert.equal(denied.status, 'failed'); assert.equal(denied.attempts, 1);
});
test('general action retry requires a host safe-to-retry marker and can be cancelled while waiting', async t => {
  const f = await fixture(t);
  const task = await f.scheduler.create({ kind: 'action', title: 'QA action', text: 'public fixture', dueAt: new Date(f.options.now()).toISOString() });
  let calls = 0;
  f.scheduler.execute = async () => { calls++; throw Object.assign(Error('Connection error'), { retrySafe: true }); };
  await f.scheduler.runDue(); assert.equal(task.status, 'pending');
  await f.scheduler.cancel(task.id); f.advance(600000); await f.scheduler.runDue(); assert.equal(calls, 1);
  const unsafe = await f.scheduler.create({ kind: 'action', title: 'QA uncertain', text: 'public fixture', dueAt: new Date(f.options.now()).toISOString() });
  f.scheduler.execute = async () => { throw Object.assign(Error('Connection error'), { retrySafe: false }); };
  await f.scheduler.runDue(); assert.equal(unsafe.status, 'failed'); assert.equal(unsafe.attempts, 1);
});
test('concurrent ticks cannot run two actions and repeat occurrences receive distinct IDs', async t => {
  const f = await fixture(t); const task = await f.scheduler.create({ kind: 'codex_notify', title: 'QA recurring', text: 'PUBLIC', dueAt: new Date(f.options.now()).toISOString(), repeatMinutes: 1 }, { sessionId: 'origin-chat' });
  await Promise.all([f.scheduler.runDue(), f.scheduler.runDue(), f.scheduler.runDue()]);
  assert.equal(task.status, 'pending'); assert.equal((await f.outbox.pending(thread)).length, 1);
  f.advance(60000); await f.scheduler.runDue();
  const receipts = await f.outbox.pending(thread); assert.equal(receipts.length, 2); assert.notEqual(receipts[0].id, receipts[1].id);
});
test('scheduled notification cannot be created without a valid host-bound source or destination', async t => {
  const f = await fixture(t);
  await assert.rejects(f.scheduler.create({ kind: 'codex_notify', title: 'QA', text: 'PUBLIC', dueAt: new Date(f.options.now()).toISOString() }), /INVALID_SOURCE/);
  assert.equal(f.scheduler.tasks.length, 0);
});

test('restart resumes a checkpointed action before effects but not after an effect begins', async t => {
  const f = await fixture(t); const dueAt = new Date(f.options.now()).toISOString();
  const safe = await f.scheduler.create({ kind: 'action', title: 'QA safe', text: 'PUBLIC', dueAt });
  const unsafe = await f.scheduler.create({ kind: 'action', title: 'QA unsafe', text: 'PUBLIC', dueAt });
  safe.status = unsafe.status = 'running'; safe.attempts = unsafe.attempts = 1;
  safe.checkpoint = { sessionId: 'safe-session', sideEffectStarted: false };
  unsafe.checkpoint = { sessionId: 'unsafe-session', sideEffectStarted: true };
  await f.scheduler.save();
  let resumed = 0;
  const restarted = new Scheduler(f.root, { ...f.options, execute: async task => { resumed++; assert.equal(task.id, safe.id); assert.equal(task.attempts, 2); return 'public read done'; } });
  await restarted.init(); assert.equal(restarted.tasks.find(t => t.id === unsafe.id).status, 'failed');
  await restarted.runDue(); assert.equal(resumed, 0);
  f.advance(30000); await restarted.runDue(); assert.equal(resumed, 1);
  assert.equal(restarted.tasks.find(t => t.id === safe.id).status, 'completed');
});

test('a long model action cannot block a fixed notification or clear its activity state', async t => {
  const f = await fixture(t); const activity = []; let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  f.scheduler.onActivity = busy => activity.push(busy);
  f.scheduler.execute = async () => { entered(); await new Promise(resolve => { release = resolve; }); return 'PUBLIC DONE'; };
  await f.scheduler.create({ kind: 'action', title: 'QA long action', text: 'PUBLIC', dueAt: new Date(f.options.now()).toISOString() });
  const action = f.scheduler.runDue({ actionOnly: true }); await started;
  const notification = await f.create();
  await f.scheduler.runDue({ directOnly: true });
  assert.equal(notification.delivery.status, 'queued'); assert.equal(f.scheduler.running, true);
  assert.deepEqual(activity, [true]);
  release(); await action; assert.deepEqual(activity, [true, false]);
});
