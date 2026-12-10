import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Dreamer } from '../dream.mjs';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/// 固定时钟：测试不该看真实时间。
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

/// 一个最小的 history：够 dream 读消息、写梦。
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
  // 14:20 减 30 分钟 = 13:50
  const due = dreamer.sendTimeFor('2026-12-11');
  const d = new Date(due);
  assert.equal(d.getHours(), 13);
  assert.equal(d.getMinutes(), 50);
});

test('数据够多时取中位数，不被单日异常带偏', async () => {
  const { dreamer } = await makeDreamer();
  dreamer.state.activity = {
    '2026-12-04': '10:00', '2026-12-05': '10:10', '2026-12-06': '09:50',
    '2026-12-07': '10:05', '2026-12-08': '23:59', // 这天熬夜，不该把整体拖走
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
    messages: { main: [{ role: 'user', text: '今天把空间收尾了', createdAt: '2026-12-10T22:00:00' }] },
  });
  dreamer.history = history;
  await dreamer.recordActivity(new Date('2026-12-10T23:00:00').getTime());
  c.at('2026-12-11T00:30:00');   // 才过 1.5 小时
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-10'], undefined);
  c.at('2026-12-11T01:30:00');   // 过了 2.5 小时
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

test('超长文本被截到 150 字', async () => {
  const { dreamer, clock: c } = await makeDreamer({
    start: '2026-12-10T20:00:00',
    generate: async () => '很'.repeat(400),
  });
  dreamer.history = fakeHistory({
    items: [{ id: 'main', isDefault: true }],
    messages: { main: [{ role: 'user', text: '做事', createdAt: '2026-12-10T19:00:00' }] },
  });
  await dreamer.recordActivity(new Date('2026-12-10T20:00:00').getTime());
  c.at('2026-12-11T00:00:00');
  await dreamer.tick();
  assert.equal(dreamer.state.dreams['2026-12-10'].text.length, 150);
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

test('当天已经聊过就不发', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({ start: '2026-12-11T09:00:00' });
  dreamer.history = fakeHistory({ items: [{ id: 'main', isDefault: true }], writes });
  dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '10:00', '2026-12-11': '09:00' };
  dreamer.state.dreams = { '2026-12-10': { text: '昨天我们收尾了空间。', sent: false } };
  c.at('2026-12-11T10:00:00');
  await dreamer.tick();
  assert.equal(writes.length, 0);
  assert.equal(dreamer.state.dreams['2026-12-10'].sent, false);
});

test('还没到发信时间不发', async () => {
  const writes = [];
  const { dreamer, clock: c } = await makeDreamer({ start: '2026-12-11T08:00:00' });
  dreamer.history = fakeHistory({ items: [{ id: 'main', isDefault: true }], writes });
  dreamer.state.activity = { '2026-12-09': '10:00', '2026-12-10': '10:00' };
  dreamer.state.dreams = { '2026-12-10': { text: '昨天我们收尾了空间。', sent: false } };
  c.at('2026-12-11T09:00:00');   // 9:30 才到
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
  // 同一天取最早的：16:00 那条不能顶掉 10:02。
  assert.equal(dreamer.state.activity['2026-12-08'], '10:02');
  assert.equal(dreamer.state.activity['2026-12-09'], '09:58');
});
