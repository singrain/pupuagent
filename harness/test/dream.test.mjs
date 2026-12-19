import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Dreamer } from '../dream.mjs';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/// Fixed clock: tests must not look at real time.
function clock(start) {
  let current = new Date(start).getTime();
  return {
    now: () => current,
    at: iso => { current = new Date(iso).getTime(); },
    advance: ms => { current += ms; },
  };
}

async function makeDreamer({ start = '2026-12-10T09:00:00', generate, history, enabled } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-dream-'));
  const c = clock(start);
  const dreamer = new Dreamer(root, {
    now: c.now,
    history,
    generate: generate ?? (async () => '昨天我们把空间的收尾做完了。'),
    enabled: enabled ?? (() => true),
  });
  await dreamer.init();
  return { dreamer, clock: c, root };
}

/// A minimal history: enough for dream to read messages and write dreams.
function fakeHistory({ items = [], messages = {}, writes = [] } = {}) {
  return {
    list: async () => ({ items }),
    open: async id => ({ messages: messages[id] ?? [] }),
    appendDream: async (id, text) => { writes.push({ id, text }); },
  };
}

test('第一次活动只记最早的，同一天后来的不覆盖', async () => {
  const { dreamer } = await makeDreamer();
  await dreamer.recordActivity(new Date('2026-12-10T10:04:00').getTime());
  await dreamer.recordActivity(new Date('2026-12-10T15:30:00').getTime());
  assert.equal(dreamer.state.activity['2026-12-10'], '10:04');
});

test('超过两周的作息会被裁掉', async () => {
  const { dreamer } = await makeDreamer({ start: '2026-12-10T09:00:00' });
  await dreamer.recordActivity(new Date('2026-11-01T10:00:00').getTime());
  await dreamer.recordActivity(new Date('2026-12-10T09:00:00').getTime());
  assert.equal(dreamer.state.activity['2026-11-01'], undefined);
});

test('没有数据时算不出发信时间，也就不发', async () => {
  const { dreamer } = await makeDreamer();
  assert.equal(dreamer.sendTimeFor('2026-12-10'), null);
});

test('只有一两天数据时用最近一次', async () => {
  const { dreamer } = await makeDreamer();
  dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '14:20' };
  // 14:20 minus 30 minutes = 13:50
  const due = dreamer.sendTimeFor('2026-12-11');
  const d = new Date(due);
  assert.equal(d.getHours(), 13);
  assert.equal(d.getMinutes(), 50);
});

test('数据够多时取中位数，不被单日异常带偏', async () => {
  const { dreamer } = await makeDreamer();
  dreamer.state.activity = {
    '2026-12-04': '10:00', '2026-12-05': '10:10', '2026-12-06': '09:50',
    '2026-12-07': '10:05', '2026-12-08': '23:59', // a late night; must not drag the median
    '2026-12-09': '10:00', '2026-12-10': '10:00',
  };
  const due = dreamer.sendTimeFor('2026-12-11');
  const d = new Date(due);
  assert.equal(d.getHours(), 9);
  assert.equal(d.getMinutes(), 30);
});

test('安静够久才生成', async () => {
  const { dreamer, clock: c } = await makeDreamer({ start: '2026-12-10T23:00:00' });
  const history = fakeHistory({
    items: [{ id: 'main', isDefault: true }],
    messages: { main: [{ role: 'user', text: '今天把空间收尾了', createdAt: '2026-12-10T23:00:00' }] },
  });
  dreamer.history = history;
  await dreamer.recordActivity(new Date('2026-12-10T23:00:00').getTime());
  c.at('2026-12-11T00:30:00');   // only 1.5 hours passed
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-10'], undefined);
  c.at('2026-12-11T01:30:00');   // 2.5 hours passed
  await dreamer.tick();
  assert.ok(dreamer.state.dreams['2026-12-10']?.text);
});

test('SKIP 不落盘文本，那一天就是空的', async () => {
  const { dreamer, clock: c } = await makeDreamer({
    start: '2026-12-10T20:00:00',
    generate: async () => 'SKIP',
  });
  dreamer.history = fakeHistory({
    items: [{ id: 'main', isDefault: true }],
    messages: { main: [{ role: 'user', text: '嗯', createdAt: '2026-12-10T19:00:00' }] },
  });
  await dreamer.recordActivity(new Date('2026-12-10T20:00:00').getTime());
  c.at('2026-12-11T00:00:00');
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-10'].text, '');
  assert.equal(dreamer.state.dreams['2026-12-10'].skipped, true);
});

test('梦不超过上限时原样保留（150 字不再被腰斩）', async () => {
  const { dreamer, clock: c } = await makeDreamer({
    start: '2026-12-10T20:00:00',
    generate: async () => '我们做了很多事情。'.repeat(30),
  });
  dreamer.history = fakeHistory({
    items: [{ id: 'main', isDefault: true }],
    messages: { main: [{ role: 'user', text: '做事', createdAt: '2026-12-10T19:00:00' }] },
  });
  await dreamer.recordActivity(new Date('2026-12-10T20:00:00').getTime());
  c.at('2026-12-11T00:00:00');
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-10'].text, '我们做了很多事情。'.repeat(30));
});

test('超过 1000 字符时在句子边界截断，不留半句', async () => {
  const long = '我们今天做了很多事情，把一个又一个问题收拾干净。'.repeat(80);
  const { dreamer, clock: c } = await makeDreamer({
    start: '2026-12-10T20:00:00',
    generate: async () => long,
  });
  dreamer.history = fakeHistory({
    items: [{ id: 'main', isDefault: true }],
    messages: { main: [{ role: 'user', text: '做事', createdAt: '2026-12-10T19:00:00' }] },
  });
  await dreamer.recordActivity(new Date('2026-12-10T20:00:00').getTime());
  c.at('2026-12-11T00:00:00');
  await dreamer.tick();
  const text = dreamer.state.dreams['2026-12-10'].text;
  assert.ok(text.length > 900 && text.length <= 1000);
  assert.ok(text.endsWith('。'));
  assert.ok(long.startsWith(text));
});

test('单句超过上限时保留到句号，不截半句', async () => {
  const long = '啊'.repeat(1100) + '。' + '后面还有。';
  const { dreamer, clock: c } = await makeDreamer({
    start: '2026-12-10T20:00:00',
    generate: async () => long,
  });
  dreamer.history = fakeHistory({
    items: [{ id: 'main', isDefault: true }],
    messages: { main: [{ role: 'user', text: '做事', createdAt: '2026-12-10T19:00:00' }] },
  });
  await dreamer.recordActivity(new Date('2026-12-10T20:00:00').getTime());
  c.at('2026-12-11T00:00:00');
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-10'].text, '啊'.repeat(1100) + '。');
});

test('到点且用户还没开口，就写进主会话', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({ start: '2026-12-10T10:00:00' });
  dreamer.history = fakeHistory({ items: [{ id: 'main', isDefault: true }], writes });
  dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '10:00' };
  dreamer.state.dreams = { '2026-12-10': { text: '昨天我们收尾了空间。', sent: false } };
  c.at('2026-12-11T09:30:00');
  await dreamer.tick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].id, 'main');
  assert.equal(dreamer.state.dreams['2026-12-10'].sent, true);
});

test('当天已经聊过：等对话安静 5 分钟再补发', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({ start: '2026-12-11T09:58:00' });
  dreamer.history = fakeHistory({ items: [{ id: 'main', isDefault: true }], writes });
  dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '10:00', '2026-12-11': '09:00' };
  dreamer.state.lastActiveAt = '2026-12-11T09:58:00';
  dreamer.state.dreams = { '2026-12-10': { text: '昨天我们收尾了空间。', sent: false } };
  c.at('2026-12-11T10:00:00');   // only 2 minutes quiet
  await dreamer.tick();
  assert.equal(writes.length, 0);
  c.at('2026-12-11T10:04:00');   // 6 minutes quiet
  await dreamer.tick();
  assert.equal(writes.length, 1);
  assert.equal(dreamer.state.dreams['2026-12-10'].sent, true);
});

test('还没到发信时间不发', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({ start: '2026-12-11T08:00:00' });
  dreamer.history = fakeHistory({ items: [{ id: 'main', isDefault: true }], writes });
  dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '10:00' };
  dreamer.state.dreams = { '2026-12-10': { text: '昨天我们收尾了空间。', sent: false } };
  c.at('2026-12-11T09:00:00');   // 9:30 not reached yet
  await dreamer.tick();
  assert.equal(writes.length, 0);
});

test('只发一次：已发过的第二天不会再发', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({ start: '2026-12-11T09:30:00' });
  dreamer.history = fakeHistory({ items: [{ id: 'main', isDefault: true }], writes });
  dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '10:00' };
  dreamer.state.dreams = { '2026-12-10': { text: '昨天我们收尾了空间。', sent: true } };
  c.at('2026-12-11T09:30:00');
  await dreamer.tick();
  assert.equal(writes.length, 0);
});

test('开关关掉之后什么都不做', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({
    start: '2026-12-11T09:30:00',
    enabled: () => false,
  });
  dreamer.history = fakeHistory({ items: [{ id: 'main', isDefault: true }], writes });
  dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '10:00' };
  dreamer.state.dreams = { '2026-12-10': { text: '昨天我们收尾了空间。', sent: false } };
  c.at('2026-12-11T09:30:00');
  await dreamer.tick();
  assert.equal(writes.length, 0);
});

test('老用户升级：从历史回填作息', async () => {
  const { dreamer } = await makeDreamer({ start: '2026-12-10T12:00:00' });
  dreamer.history = fakeHistory({
    items: [{ id: 'a', isDefault: true }],
    messages: {
      a: [
        { role: 'user', text: '早', createdAt: '2026-12-08T10:02:00' },
        { role: 'user', text: '又一句', createdAt: '2026-12-08T16:00:00' },
        { role: 'user', text: '早', createdAt: '2026-12-09T09:58:00' },
      ],
    },
  });
  const filled = await dreamer.backfill();
  assert.ok(filled > 0);
  // Same day takes the earliest: the 16:00 entry must not override 10:02.
  assert.equal(dreamer.state.activity['2026-12-08'], '10:02');
  assert.equal(dreamer.state.activity['2026-12-09'], '09:58');
});

test('午休不定稿，跨日后只汇总个人聊天和项目，不读任务或外部渠道', async () => {
  const inputs = [];
  const items = [
    { id: 'main', kind: 'chat', isDefault: true },
    { id: 'work', kind: 'project' },
    { id: 'internal', kind: 'task' },
    { id: 'channel', kind: 'chat', source: 'telegram' },
  ];
  const history = fakeHistory({
    items,
    messages: Object.fromEntries(items.map(({ id }, i) => [id, [
      { role: 'user', text: id, createdAt: i === 0 ? '2026-12-10T09:00:00' : '2026-12-10T20:00:00' },
    ]])),
  });
  const { dreamer, clock: c } = await makeDreamer({ history, generate: async messages => {
    inputs.push(messages.map(m => m.text));
    return 'SKIP';
  } });
  await dreamer.recordActivity();
  c.at('2026-12-10T13:00:00');
  await dreamer.tick();
  assert.deepEqual(inputs, []);
  c.at('2026-12-11T09:00:00');
  await dreamer.backfill();
  await dreamer.tick();
  assert.deepEqual(inputs, [['main', 'work']]);
});

test('生成期间关闭能力，不投递', async () => {
  let enabled = true;
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({
    history: fakeHistory({ items: [{ id: 'main', isDefault: true }], writes,
      messages: { main: [{ role: 'user', text: 'hello', createdAt: '2026-12-10T09:00:00' }] } }),
    enabled: () => enabled,
    generate: async () => { enabled = false; return '昨天'; },
  });
  await dreamer.recordActivity();
  c.advance(DAY);
  await dreamer.tick();
  assert.deepEqual(writes, []);
  assert.deepEqual(dreamer.state.dreams, {});
});

test('真实会话中梦进入模型上下文、未读和修订号，重试不重复投递', async () => {
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const { SessionHistory } = await import('../store/history.mjs');
  const { dreamer, root, clock: c } = await makeDreamer();
  const history = dreamer.history = new SessionHistory(root);
  const manager = SessionManager.create(root, join(root, 'sessions'));
  manager.appendMessage({ role: 'user', content: '早', timestamp: Date.now() - 2000 });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: '早呀' }], timestamp: Date.now() - 1000 });
  const id = manager.getSessionId();
  await history.markRead(id);
  const revision = await history.revision(id);
  const events = [];
  dreamer.onDelivery = session => events.push(session);
  dreamer.state.activity = { '2026-12-10': '09:00' };
  const dream = { text: '昨天我们聊了空间。', sent: false };
  dreamer.state.dreams['2026-12-10'] = dream;
  c.advance(DAY);
  await dreamer.tick();
  assert.deepEqual(events, [id]);
  assert.notEqual(await history.revision(id), revision);
  assert.equal(await history.unreadTotal(), 1);
  assert.equal((await history.open(id)).messages.at(-1).text, dream.text);
  dream.sent = false;
  await dreamer.tick();
  assert.deepEqual(events, [id]);
  const messages = SessionManager.open(manager.getSessionFile()).buildSessionContext().messages;
  assert.equal(messages.length, 3);
  assert.equal(messages.at(-1).role, 'assistant');
  assert.equal(messages.at(-1).content[0].text, dream.text);
  await history.open(id, true);
  assert.equal(await history.unreadTotal(), 0);
});

test('生成期间用户已经开口：梦先留着，等安静 5 分钟再补发', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({
    history: fakeHistory({ items: [{ id: 'main', isDefault: true }], writes,
      messages: { main: [{ role: 'user', text: '画猫', createdAt: '2026-12-10T09:00:00' }] } }),
    generate: async () => { await dreamer.recordActivity(); return '昨天画了猫'; },
  });
  await dreamer.recordActivity();
  c.advance(DAY);
  await dreamer.tick();
  await dreamer.tick();
  assert.ok(dreamer.state.activity['2026-12-11']);
  assert.equal(dreamer.state.dreams['2026-12-10']?.text, '昨天画了猫');
  assert.deepEqual(writes, []);
  c.advance(6 * 60 * 1000);
  await dreamer.tick();
  assert.equal(writes.length, 1);
});

test('过了中午，昨天的梦不再补发也不再补生成', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({ start: '2026-12-11T12:30:00' });
  dreamer.history = fakeHistory({ items: [{ id: 'main', isDefault: true }], writes,
    messages: { main: [{ role: 'user', text: '昨天聊了空间', createdAt: '2026-12-10T09:00:00' }] } });
  dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '10:00' };
  dreamer.state.dreams = { '2026-12-10': { text: '昨天我们收尾了空间。', sent: false } };
  await dreamer.tick();
  assert.equal(writes.length, 0);
  const fresh = await makeDreamer({ start: '2026-12-11T12:30:00', history: dreamer.history,
    generate: async () => '不该出现' });
  fresh.dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '10:00' };
  await fresh.dreamer.tick();
  assert.equal(fresh.dreamer.state.dreams['2026-12-10'], undefined);
});

test('上午才开机：昨天没来得及生成，补生成并送出', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({
    start: '2026-12-16T09:40:00',
    history: fakeHistory({ items: [{ id: 'main', isDefault: true }], writes,
      messages: { main: [{ role: 'user', text: '昨天做了空间', createdAt: '2026-12-15T10:00:00' }] } }),
    generate: async () => '昨天我们把空间修好了。',
  });
  dreamer.state.activity = { '2026-12-15': '09:00', '2026-12-16': '09:30' };
  dreamer.state.lastActiveAt = '2026-12-16T09:30:00';
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-15']?.text, '昨天我们把空间修好了。');
  assert.equal(writes.length, 1);
  assert.equal(dreamer.state.dreams['2026-12-15'].sent, true);
});

test('生成失败留痕并退避重试，不用每分钟打一次模型', async () => {
  let calls = 0;
  let fail = true;
  const events = [];
  const { dreamer, clock: c } = await makeDreamer({
    start: '2026-12-11T01:30:00',
    history: fakeHistory({ items: [{ id: 'main', isDefault: true }],
      messages: { main: [{ role: 'user', text: '昨天干活', createdAt: '2026-12-10T22:00:00' }] } }),
    generate: async () => {
      calls += 1;
      if (fail) throw Object.assign(new Error('DREAM_INCOMPLETE'), { stopReason: 'error', detail: '400 MissingSessionID' });
      return '昨天我们把活干完了。';
    },
  });
  dreamer.onFailure = (day, failure) => events.push({ day, ...failure });
  await dreamer.tick();
  assert.equal(calls, 1);
  const failure = dreamer.state.failures['2026-12-10'];
  assert.equal(failure.attempts, 1);
  assert.equal(failure.stopReason, 'error');
  assert.ok(failure.message.includes('MissingSessionID'));
  assert.equal(events.length, 1);
  assert.equal(dreamer.state.dreams['2026-12-10'], undefined);
  c.at('2026-12-11T01:31:00');   // no retry during backoff
  await dreamer.tick();
  assert.equal(calls, 1);
  c.at('2026-12-11T01:36:00');   // 5 minutes reached, try again
  await dreamer.tick();
  assert.equal(calls, 2);
  assert.equal(dreamer.state.failures['2026-12-10'].attempts, 2);
  fail = false;
  c.at('2026-12-11T01:52:00');   // second backoff (15 min) passed
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-10']?.text, '昨天我们把活干完了。');
  assert.equal(dreamer.state.failures['2026-12-10'], undefined);
});

test('空回答记失败，不等于 SKIP', async () => {
  let reply = '';
  const { dreamer, clock: c } = await makeDreamer({
    start: '2026-12-11T01:30:00',
    history: fakeHistory({ items: [{ id: 'main', isDefault: true }],
      messages: { main: [{ role: 'user', text: '昨天干活', createdAt: '2026-12-10T22:00:00' }] } }),
    generate: async () => reply,
  });
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-10'], undefined);
  assert.equal(dreamer.state.failures['2026-12-10'].errorCode, 'EMPTY_RESPONSE');
  reply = 'SKIP';
  c.at('2026-12-11T01:36:00');
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-10'].skipped, true);
});

test('backfill 以真实消息为准，纠正被任务提示污染的作息', async () => {
  const { dreamer } = await makeDreamer({ start: '2026-12-14T12:00:00' });
  dreamer.state.activity = { '2026-12-14': '08:00' };
  dreamer.history = fakeHistory({
    items: [{ id: 'main', kind: 'chat', isDefault: true }, { id: 'daily', kind: 'task' }],
    messages: {
      main: [{ role: 'user', text: '早', createdAt: '2026-12-14T09:36:00' }],
      daily: [{ role: 'user', text: '跑一下看板', createdAt: '2026-12-14T08:00:00' }],
    },
  });
  await dreamer.backfill();
  assert.equal(dreamer.state.activity['2026-12-14'], '09:36');
});

test('channel activity delays delivery without changing the personal routine or scanning old chats', async () => {
  const history = fakeHistory({items:[{id:'old',updatedAt:'2026-10-01T12:00:00'}, {id:'private',source:'weixin'}]});
  let opened = 0;
  history.open = async () => { opened++; return {messages:[]}; };
  const {dreamer,clock,root} = await makeDreamer({history});
  await dreamer.recordChannelActivity();
  const restored = new Dreamer(root,{history,now:clock.now});
  await restored.init();
  await restored.backfill();
  await restored.tick();
  assert.equal(opened,0);
  assert.deepEqual(restored.state.activity,{});
  assert.equal(restored._idleForDelivery(clock.now()),false);
  clock.advance(300000);
  assert.equal(restored._idleForDelivery(clock.now()),true);
});
