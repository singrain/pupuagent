import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory, appendScheduledToManager } from '../store/history.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { recordScheduledNotice } from '../scheduler/scheduled-history.mjs';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-scheduled-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  const notices = [];
  let clock = Date.parse('2026-10-19T06:00:00Z');
  const scheduler = new Scheduler(root, {
    now: () => clock,
    execute: async () => 'PUBLIC RESULT',
    recordEvent: (task, event) => recordScheduledNotice(history, task, event),
    notify: event => notices.push(event),
  });
  await scheduler.init();
  return { root, history, chat, notices, scheduler, now: () => new Date(clock).toISOString() };
}

test('scheduled outcome is written into conversation history and linked from the notice', async t => {
  const f = await setup(t);
  const task = await f.scheduler.create(
    { kind: 'reminder', title: '喝水', text: '该喝水了', dueAt: f.now() },
    { sessionId: f.chat.id },
  );
  await f.scheduler.runDue();
  assert.equal(task.status, 'completed');
  assert.equal(f.notices.length, 1);
  const notice = f.notices[0];
  assert.equal(notice.sessionId, f.chat.id);
  assert.ok(notice.messageId);
  assert.match(notice.text, /该喝水了/);

  const page = await f.history.open(f.chat.id);
  const stored = page.messages.find(m => m.id === notice.messageId);
  assert.equal(stored.role, 'assistant');
  assert.match(stored.text, /该喝水了/);
  assert.equal(stored.scheduled.taskId, task.id);
  assert.equal(stored.scheduled.kind, 'reminder');

  // The persisted card keeps the link after restart, and acknowledging the toast
  // must not remove the message from the chat or from model context.
  const saved = JSON.parse(await readFile(join(f.root, 'tasks.json'), 'utf8'));
  assert.equal(saved.events[0].sessionId, f.chat.id);
  assert.equal(saved.events[0].messageId, notice.messageId);
  await f.scheduler.ack(notice.id);
  assert.equal(f.scheduler.events.length, 0);
  const afterAck = await f.history.open(f.chat.id);
  assert.ok(afterAck.messages.some(m => m.id === notice.messageId));
  // The message is on the branch that builds the next model request, not just in the UI projection.
  const pointer = JSON.parse(await readFile(join(f.root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(f.root, 'sessions'), f.root);
  assert.ok(manager.buildSessionContext().messages.some(m => m.role === 'assistant'
    && JSON.stringify(m.content).includes('该喝水了')));
});

test('recording the same event twice is idempotent and does not duplicate the chat message', async t => {
  const f = await setup(t);
  const task = await f.scheduler.create(
    { kind: 'action', title: '日报', text: '整理今天的工作', dueAt: f.now() },
    { sessionId: f.chat.id },
  );
  await f.scheduler.runDue();
  const notice = f.notices[0];
  const before = (await f.history.open(f.chat.id)).messages.length;
  const again = await recordScheduledNotice(f.history, task, notice);
  assert.deepEqual(again, { sessionId: f.chat.id, messageId: notice.messageId });
  assert.equal((await f.history.open(f.chat.id)).messages.length, before);
  assert.match(notice.text, /PUBLIC RESULT/);
});

test('a notice appended while its conversation is mid-turn stays on the same branch', async t => {
  const f = await setup(t);
  const pointer = JSON.parse(await readFile(join(f.root, 'active-session.json'), 'utf8'));
  const live = SessionManager.open(pointer.path, join(f.root, 'sessions'), f.root);
  live.appendMessage({ role: 'user', content: [{ type: 'text', text: '帮我看看' }], timestamp: Date.now() });
  const saved = appendScheduledToManager(live, f.chat.id, {
    eventId: 'event-1', taskId: 'task-1', kind: 'reminder', title: '喝水',
    text: '到时间啦：该喝水了', createdAt: new Date().toISOString(),
  });
  assert.ok(saved.messageId);
  // The in-flight turn later writes its answer through the same manager.
  live.appendMessage({ role: 'assistant', content: [{ type: 'text', text: '好的' }], timestamp: Date.now(), stopReason: 'stop' });
  const page = await f.history.open(f.chat.id);
  assert.deepEqual(page.messages.map(m => m.text), ['帮我看看', '到时间啦：该喝水了', '好的']);
});

test('quick reminders without an owner session fall back to the active conversation', async t => {
  const f = await setup(t);
  const other = await f.history.create();
  const task = await f.scheduler.create({ kind: 'reminder', title: '站起来', text: '活动一下', dueAt: f.now() });
  assert.equal(task.ownerSessionId, null);
  await f.scheduler.runDue();
  assert.equal(f.notices[0].sessionId, other.id);
  assert.ok((await f.history.open(other.id)).messages.some(m => m.id === f.notices[0].messageId));
});
