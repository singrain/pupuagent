import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HELPER_TOOLS, HELPER_TIMEOUT_MS, MAX_HELPERS, toolBudgetMs, helperPrompt, helperDiagnosis, helperStatus } from '../agent/helper.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';

/// Helper is read-only: one write tool leaking in means it changed my files.
test('分身拿不到任何会改东西的工具', () => {
  for (const forbidden of ['file_write', 'file_edit', 'file_move', 'run_command', 'desktop_call', 'schedule_task']) {
    assert.equal(HELPER_TOOLS.includes(forbidden), false, `${forbidden} 不该给分身`);
  }
  // Read tools all present, or it can only say I can't see.
  for (const needed of ['file_read', 'file_ls', 'file_search', 'web_read', 'web_search', 'weather_query']) {
    assert.equal(HELPER_TOOLS.includes(needed), true, `${needed} 应该给分身`);
  }
});

test('交待任务时把边界和禁区说清楚', () => {
  const text = helperPrompt({ task: '查鉴权怎么做的', expect: '文件与行号' });
  assert.match(text, /查鉴权怎么做的/);
  assert.match(text, /文件与行号/);
  assert.match(text, /不能改文件/);
  assert.match(text, /没找到就说没找到/);
  // First version said keep under N chars and three helpers returned hundreds of
  // words instead of a line; also say no process and no repeats.
  assert.match(text, /最多 \d+ 字/);
  assert.match(text, /不是过程/);
  // No you-are-an-expert: adds nothing.
  assert.equal(/你是.{0,6}专家/.test(text), false);
});

test('失败要交代做到哪，不能只回一句失败', () => {
  const said = helperDiagnosis({ reason: '超时了', toolCalls: ['file_search', 'file_read'] });
  assert.match(said, /超时/);
  assert.match(said, /file_search/);
  // Say something human when nothing matched, not empty.
  assert.ok(helperDiagnosis({}).length > 0);
});

test('状态行说清几个、在干什么', () => {
  assert.equal(helperStatus([]), null, '没有分身就不显示');
  assert.match(helperStatus([{ task: '查鉴权实现' }]).text, /分身 1 个/);
  const two = helperStatus([{ task: '查鉴权' }, { task: '查数据库' }]);
  assert.equal(two.count, 2);
  assert.match(two.text, /分身 2 个/);
});

const engineWith = ({ enabled = true, run } = {}) => ({
  store: { abilities: { enabled: () => enabled } },
  helperModel: async () => 'fixture-model',
  runHelper: run || (async ({ task }) => `结论：${task}`),
});

const build = (engine, options = {}) =>
  PiEngine.prototype.helperTools.call(engine, {}, { options, key: '', available: [] });

test('关掉能力后不再提供分身工具', () => {
  assert.equal(build(engineWith({ enabled: false })).length, 0);
});

test('一个多步活的场合里能同时派几个，并各自拿到结论', async () => {
  const tools = build(engineWith());
  assert.equal(tools.length, 1);
  const result = await tools[0].execute('call', {
    tasks: [{ task: '查鉴权' }, { task: '查数据库' }],
  }, undefined);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.ok, true);
  assert.equal(payload.results.length, 2);
  assert.match(payload.results[0].text, /查鉴权/);
  assert.match(payload.results[1].text, /查数据库/);
});

test('超过上限的只派前几个，不会无限分', async () => {
  const tools = build(engineWith());
  const result = await tools[0].execute('call', {
    tasks: Array.from({ length: MAX_HELPERS + 4 }, (_, index) => ({ task: `活 ${index}` })),
  }, undefined);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.results.length, MAX_HELPERS);
  assert.ok(MAX_HELPERS >= 10, '分身并发上限至少 10 个');
});

test('分身失败时带回诊断，主对话不用猜', async () => {
  const tools = build(engineWith({
    run: async () => { throw new Error('读文件失败了'); },
  }));
  const result = await tools[0].execute('call', { tasks: [{ task: '查鉴权' }] }, undefined);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.ok, false);
  assert.equal(payload.results[0].ok, false);
  assert.match(payload.results[0].diagnosis, /读文件失败了/);
  // Explicitly say don't invent conclusions for it.
  assert.match(payload.note, /不要替它编结论/);
});

test('没说要做什么就不派', async () => {
  const tools = build(engineWith());
  const result = await tools[0].execute('call', { tasks: [] }, undefined);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.ok, false);
  assert.match(payload.error, /HELPER_TASK_REQUIRED/);
});

test('定时任务和派活的执行体不再派生分身', () => {
  for (const options of [{ taskId: 't1' }, { delegated: true }, { notification: true }, { repairWorkspace: '/tmp' }]) {
    assert.equal(build(engineWith(), options).length, 0, `${JSON.stringify(options)} 不该有分身`);
  }
});

test('一轮里反复派会被拦住', async () => {
  // A per-call cap stops ten at once but not one every so often — that is the spending.
  const engine = engineWith();
  const tools = build(engine);
  for (let round = 0; round < 3; round += 1) {
    const result = await tools[0].execute('call', { tasks: [{ task: '查点东西' }] }, undefined);
    const payload = JSON.parse(result.content[0].text);
    if (round < 2) assert.equal(payload.ok, true, );
    else assert.match(payload.error, /HELPER_LIMIT/, '第三次该拦住');
  }
});

test('分身运行时主回合按分身上限等待，不会被 90 秒通用工具超时掐断', () => {
  assert.ok(toolBudgetMs('spawn_helper') > HELPER_TIMEOUT_MS, '主回合预算必须比分身自己的超时更长');
  assert.equal(toolBudgetMs('file_read'), 90000);
  assert.equal(toolBudgetMs('run_command'), 300000);
});

test('主回合取消时正在运行的分身也会收到中止信号', async () => {
  let seen = null;
  const tools = build(engineWith({
    run: ({ signal }) => {
      seen = signal;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('HELPER_ABORTED')), { once: true });
      });
    },
  }));
  const controller = new AbortController();
  const pending = tools[0].execute('call', { tasks: [{ task: '查点东西' }] }, controller.signal);
  await new Promise(resolve => setTimeout(resolve, 5));
  controller.abort();
  const payload = JSON.parse((await pending).content[0].text);
  assert.equal(seen?.aborted, true);
  assert.equal(payload.results[0].ok, false);
  assert.match(payload.results[0].error, /已取消/);
  assert.doesNotMatch(payload.results[0].error, /超时/);
});

test('结果里带上这次用的模型，别再让人猜', async () => {
  const engine = engineWith();
  engine.helperModelOverride = () => ({ config: { model: 'glm-5.3' }, key: 'k' });
  const tools = build(engine);
  const payload = JSON.parse((await tools[0].execute('call', { tasks: [{ task: '查点东西' }] }, undefined)).content[0].text);
  assert.equal(payload.model, 'glm-5.3', '用了哪个模型要能在结果里看到');
});
