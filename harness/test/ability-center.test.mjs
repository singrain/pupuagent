import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AbilityCenter } from '../channels/ability-center.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
import { Companion } from '../agent/companion.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { capabilityCatalog } from '../tool/capabilities.mjs';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-ability-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const center = new AbilityCenter(root); await center.init();
  const set = (id, enabled, extra = {}) => center.set({ id, enabled, revision: center.state.revision, confirmImpact: true, ...extra });
  return { root, center, set };
}

test('existing abilities default on; persist disabled state without changing data or grants', async t => {
  const { root, center, set } = await fixture(t);
  assert.ok(center.list().items.every(item => item.enabled));
  await set('commands', false);
  const restored = new AbilityCenter(root); await restored.init();
  assert.equal(restored.enabled('commands'), false);
  assert.equal(restored.enabled('files'), true);
  assert.equal(restored.list({ pendingTasks: 3 }).pendingTasks, 3);
});

test('explicit confirmation, live busy check and revision serialize conflicting clients', async t => {
  const { center, set } = await fixture(t);
  await assert.rejects(set('commands', false, { confirmImpact: false }), /CONFIRM_REQUIRED/);
  await assert.rejects(center.set({ id: 'commands', enabled: false, revision: 0, confirmImpact: true }, { busy: () => true }), /ABILITY_BUSY/);
  assert.equal(center.enabled('commands'), true);
  const results = await Promise.allSettled([set('commands', false), set('desktop', false)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.match(results.find(item => item.status === 'rejected').reason.message, /STATE_CHANGED/);
  await assert.rejects(set('no-such-ability', true), /ABILITY_INVALID/);
});

test('runtime assembly, help and held tool references enforce the same switches', async t => {
  const { center, set } = await fixture(t);
  let calls = 0;
  const command = { name: 'run_command', parameters: {}, execute: async () => ++calls };
  const held = center.tools([command])[0];
  const engine = new PiEngine({ abilities: center });
  engine.memoryTools = () => [];
  engine.network.tools = () => [];
  engine.search.tools = () => [];
  const options = { toolDefinitions: undefined, commandTools: [command], desktopTools: [], codexTools: [] };
  assert.ok(engine.collectTools({}, options).some(tool => tool.name === 'run_command'));
  await set('commands', false);
  assert.throws(() => held.execute(), /ABILITY_DISABLED/);
  assert.equal(calls, 0);
  const tools = engine.collectTools({}, options);
  assert.ok(!tools.some(tool => tool.name === 'run_command'));
  assert.ok(!capabilityCatalog(tools).tools.some(tool => tool.name === 'run_command'));
  const help = await tools.find(tool => tool.name === 'capability_help').execute('fixture', {});
  assert.ok(!JSON.parse(help.content[0].text).tools.some(tool => tool.name === 'run_command'));
  await set('commands', true);
  await held.execute(); assert.equal(calls, 1);
});

test('disabled scheduling retains pending tasks and resumes using existing due rules', async t => {
  const { root, center, set } = await fixture(t);
  const notices = [];
  let now = Date.now();
  const scheduler = new Scheduler(root, { now: () => now, notify: notice => notices.push(notice), canRun: () => center.enabled('scheduler') });
  await scheduler.init();
  await scheduler.create({ kind: 'reminder', title: 'fixture', text: 'fixture', dueAt: new Date(now + 1000).toISOString() });
  await set('scheduler', false); now += 2000;
  await scheduler.runDue(); assert.equal(notices.length, 0); assert.equal(scheduler.tasks[0].status, 'pending');
  await set('scheduler', true); await scheduler.runDue(); await scheduler.runDue();
  assert.equal(notices.length, 1); assert.equal(scheduler.tasks[0].status, 'completed');
});

test('direct reminder shortcut cannot bypass the disabled scheduler', async t => {
  const { center, set } = await fixture(t);
  await set('scheduler', false);
  let called = false;
  const companion = new Companion({ abilities: center }, { scheduler: { create: () => { called = true; } } });
  const reply = await companion.send('1分钟后提醒我喝水', () => {});
  assert.match(reply.text, /定时任务已关闭/);
  assert.equal(called, false);
});
