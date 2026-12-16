import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scheduler } from '../scheduler/scheduler.mjs';

// Phone-created action task: runs locally, result must go back to the creating session.
// Only reminders used to push back; actions stayed on the Mac — invisible on the phone.
const now = () => Date.parse('2026-11-09T01:00:00Z');
const due = '2026-11-09T01:00:00Z';
const wecom = { sessionId: 's1', channel: { channelId: 'wecom', chatKey: 'single:DengYuXing', chatType: 'single' } };

function make(extra = {}) {
  return new Scheduler(mkdtempSync(join(tmpdir(), 'pupu-task-outcome-')), { now, ...extra });
}

test('an action task created on the phone sends its result back to that chat', async () => {
  const sent = [];
  const scheduler = make({ sendToChat: async args => { sent.push(args); return { ok: true }; }, execute: async () => '本月新增 3 单' });
  const task = await scheduler.create({ kind: 'action', title: '取数', text: '查一下本月订单', dueAt: due }, wecom);
  await scheduler.runDue();
  assert.equal(task.status, 'completed');
  assert.equal(sent.length, 1, '必须真的推到这个会话');
  assert.equal(sent[0].chatKey, 'single:DengYuXing');
  assert.match(sent[0].content, /本月新增 3 单/, '推出去的必须是结果本身');
  assert.match(task.result, /已发到/);
});

test('an action task created on the Mac stays local and pushes nothing', async () => {
  const sent = [];
  const scheduler = make({ sendToChat: async args => { sent.push(args); return { ok: true }; }, execute: async () => 'done locally' });
  const task = await scheduler.create({ kind: 'action', title: '取数', text: '查一下', dueAt: due }, { sessionId: 's1' });
  await scheduler.runDue();
  assert.equal(sent.length, 0);
  assert.match(task.result, /done locally/);
});

// Failures also need telling: silence at 09:00 means another silent wait tomorrow.
test('a failed action on the phone reports the failure to that chat', async () => {
  const sent = [];
  const scheduler = make({
    sendToChat: async args => { sent.push(args); return { ok: true }; },
    execute: async () => { throw new Error('boom'); },
  });
  const task = await scheduler.create({ kind: 'action', title: '取数', text: '查一下', dueAt: due }, wecom);
  await scheduler.runDue();
  assert.equal(task.status, 'failed');
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /没能完成/);
  assert.equal(task.lastError.code, 'EXECUTION');
});

test('a push that does not go through says so instead of pretending', async () => {
  const scheduler = make({ sendToChat: async () => ({ ok: false, reason: 'CHANNEL_OFFLINE' }), execute: async () => '结果在这里' });
  const task = await scheduler.create({ kind: 'action', title: '取数', text: '查一下', dueAt: due }, wecom);
  await scheduler.runDue();
  assert.match(task.result, /没发出去.*渠道当前没连上/);
});

// attempts is retries in this run and repeats reset it: runs is invisible,
// daily failures look like never ran.
test('a repeating task that keeps failing still shows how many times it ran', async () => {
  let clock = now();
  const scheduler = make({ now: () => clock, execute: async () => { throw new Error('boom'); } });
  const task = await scheduler.create({ kind: 'action', title: '日报', text: '出日报', dueAt: due, repeatMinutes: 1440 }, { sessionId: 's1' });
  await scheduler.runDue();
  assert.equal(task.attempts, 0, '下一趟的重试预算要重新算');
  assert.equal(task.runs, 1, '但跑过就得留痕');
  clock += 86400000;
  await scheduler.runDue();
  assert.equal(task.runs, 2);
  assert.equal(task.status, 'pending');
});

// Failure text must be a lead: which kind of cause, which tool.
test('a failure names the cause and the tool that errored', async () => {
  const scheduler = make({ execute: async () => { throw new Error('EXECUTION'); } });
  const task = await scheduler.create({ kind: 'action', title: '取数', text: '查一下', dueAt: due }, { sessionId: 's1' });
  task.toolErrors = [{ tool: 'file_read', message: '没有授权这个路径' }];
  await scheduler.runDue();
  assert.match(task.result, /执行未完成/);
  assert.match(task.result, /file_read/);
  assert.match(task.result, /没有授权这个路径/);
});

// Success with tool errors: give the result but say so; data may be incomplete.
test('a completed task that hit tool errors says so in its result', async () => {
  const scheduler = make({
    execute: async task => { task.toolErrors = [{ tool: 'web_search', message: 'rate limited' }, { tool: 'file_read', message: 'missing' }]; return '用了可得的部分数据'; },
  });
  const task = await scheduler.create({ kind: 'action', title: '取数', text: '查一下', dueAt: due }, { sessionId: 's1' });
  await scheduler.runDue();
  assert.equal(task.status, 'completed');
  assert.match(task.result, /用了可得的部分数据/);
  assert.match(task.result, /2 次工具报错.*web_search、file_read/);
});
