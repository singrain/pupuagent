import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scheduler } from '../scheduler/scheduler.mjs';

const make = (extra = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'pupu-task-channel-'));
  return new Scheduler(root, { now: () => Date.parse('2026-11-09T10:00:00Z'), ...extra });
};

const due = '2026-11-09T10:05:00Z';

// Default: goes back where it was created.
test('a reminder created from WeCom goes back to that chat by default', async () => {
  const sent = [];
  const scheduler = make({ sendToChat: async args => { sent.push(args); return { ok: true }; } });
  const task = await scheduler.create(
    { kind: 'reminder', title: '喝水', text: '喝水', dueAt: due },
    { sessionId: 's1', channel: { channelId: 'wecom', chatKey: 'single:DengYuXing', chatType: 'single' } },
  );
  assert.equal(task.target.channelId, 'wecom');
  assert.equal(task.target.chatKey, 'single:DengYuXing');

  const text = await scheduler.deliverReminder(task);
  assert.equal(sent.length, 1, '必须真的推到这个会话');
  assert.equal(sent[0].chatKey, 'single:DengYuXing');
  assert.match(text, /已发到/);
});

test('a reminder created on the Mac stays local and pushes nothing', async () => {
  const sent = [];
  const scheduler = make({ sendToChat: async args => { sent.push(args); return { ok: true }; } });
  const task = await scheduler.create({ kind: 'reminder', title: '喝水', text: '喝水', dueAt: due }, { sessionId: 's1' });
  assert.equal(task.target.channelId, 'local');
  const text = await scheduler.deliverReminder(task);
  assert.equal(sent.length, 0);
  assert.match(text, /到时间啦/);
});

// A failed push must not pretend: fall back locally and say why.
test('a failed push falls back to the Mac and says why', async () => {
  const scheduler = make({ sendToChat: async () => ({ ok: false, reason: 'CHANNEL_OFFLINE' }) });
  const task = await scheduler.create(
    { kind: 'reminder', title: '喝水', text: '喝水', dueAt: due },
    { sessionId: 's1', channel: { channelId: 'wecom', chatKey: 'single:DengYuXing', chatType: 'single' } },
  );
  const text = await scheduler.deliverReminder(task);
  assert.match(text, /没发出去/);
  assert.match(text, /渠道当前没连上/);
  assert.match(text, /改在本机提醒/);
});

// User can change the channel: a Mac-created task to the phone.
test('a local reminder can be redirected to a bound channel', async () => {
  const binding = { channelId: 'wecom', chatKey: 'single:DengYuXing', userId: 'DengYuXing' };
  const scheduler = make({ findBinding: async () => binding });
  const task = await scheduler.create({ kind: 'reminder', title: '喝水', text: '喝水', dueAt: due }, { sessionId: 's1' });
  assert.equal(task.target.channelId, 'local');

  await scheduler.setChannel(task.id, 'wecom', 'single:DengYuXing');
  assert.equal(task.target.channelId, 'wecom');
  assert.equal(task.target.chatKey, 'single:DengYuXing');
  assert.equal(task.origin.channelId, 'local', '原定目标要留着，才能改回来');

  await scheduler.setChannel(task.id, 'local');
  assert.equal(task.target.channelId, 'local');
});

// Unbound channels can't be chosen: no session id means guessing who to send to.
test('a channel without a binding is refused instead of guessed', async () => {
  const scheduler = make({ findBinding: async () => null });
  const task = await scheduler.create({ kind: 'reminder', title: '喝水', text: '喝水', dueAt: due }, { sessionId: 's1' });
  await assert.rejects(() => scheduler.setChannel(task.id, 'wecom', 'single:Nobody'), /NO_SESSION_FOR_CHANNEL/);
});

// Candidate list only deliverable ones.
test('delivery options list local plus real bound chats', async () => {
  const scheduler = make({
    bindings: async () => [{ channelId: 'wecom', chatKey: 'single:DengYuXing', userId: 'DengYuXing' }],
  });
  const options = await scheduler.deliveryOptions();
  assert.equal(options[0].channelId, 'local');
  assert.equal(options[1].chatKey, 'single:DengYuXing');
  assert.equal(options.length, 2);
});
