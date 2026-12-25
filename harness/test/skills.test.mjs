import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PiEngine } from '../agent/pi-engine.mjs';
import { capabilityHelp } from '../tool/capabilities.mjs';

function engine() {
  return new PiEngine({ root: '/tmp/pupu-skill-test', abilities: null });
}

test('MCP 的工具能读到详细说明', async () => {
  const guide = await engine().skillFor('mcp_install');
  assert.ok(guide, '应该有一份说明');
  assert.match(guide, /needsConfirmation/);
  assert.match(guide, /confirmed/);
});

test('空间的工具能读到详细说明', async () => {
  const guide = await engine().skillFor('spaces_import');
  assert.ok(guide);
  assert.match(guide, /index\.html/);
  assert.match(guide, /pupu\.json/);
});

test('共享空间有说明，能读到邀请加入、直接发布与删除边界', async () => {
  const guide = await engine().skillFor('shared_board');
  assert.ok(guide, '新能力也要有 L2 说明');
  assert.match(guide, /pupu1\./);
  assert.match(guide, /join/);
  assert.match(guide, /确认码/);
  assert.match(guide, /直接发布/);
  assert.match(guide, /不需要用户审核/);
  assert.match(guide, /定时任务/);
  assert.match(guide, /accept/);
  assert.match(guide, /共享空间页面/);
  assert.match(guide, /authorName/);
  assert.match(guide, /participating/);
  assert.match(guide, /不要把名字写成/);
  assert.match(guide, /删除只能在共享空间页面/);
  assert.match(guide, /mentions/);
  assert.match(guide, /默认不要带/);
  assert.match(guide, /peer-pupu/);
  assert.match(guide, /连续.*5 轮/);
  assert.match(guide, /被 @ 时/);
});

test('Live 也有说明，能读到怎么开和限制', async () => {
  const guide = await engine().skillFor('live');
  assert.ok(guide, '新能力也要有 L2 说明');
  assert.match(guide, /实时协助/);
  assert.match(guide, /退出 Live/);
  assert.match(guide, /Live 用的模型/);
  assert.match(guide, /原生实时/);
  assert.match(guide, /后台 Agent/);
  assert.match(guide, /交给后台/);
});

test('简单工具没有说明，返回 null 而不是报错', async () => {
  assert.equal(await engine().skillFor('weather_query'), null);
  assert.equal(await engine().skillFor('不存在的工具'), null);
});

test('清单能力也有说明', async () => {
  const guide = await engine().skillFor('update_plan');
  assert.ok(guide, '新能力也要有 L2 说明');
  assert.match(guide, /blocked/);
  assert.match(guide, /report_task_state/);
});

test('capability_help 带 tool 时把说明一并返回', async () => {
  const tools = [{ name: 'mcp_install', label: '安装 MCP', description: 'd', parameters: { type: 'object' } }];
  const help = capabilityHelp(
    () => tools,
    () => ({}),
    async name => (name === 'mcp_install' ? 'GUIDE_TEXT' : null),
  );
  const out = await help.execute('1', { tool: 'mcp_install' });
  const payload = JSON.parse(out.content[0].text);
  assert.equal(payload.guide, 'GUIDE_TEXT');
  assert.equal(payload.tool.name, 'mcp_install');
});

test('没有说明时 guide 字段不出现，不是空字符串', async () => {
  const tools = [{ name: 'weather_query', label: '天气', description: 'd', parameters: { type: 'object' } }];
  const help = capabilityHelp(() => tools, () => ({}), async () => null);
  const out = await help.execute('1', { tool: 'weather_query' });
  const payload = JSON.parse(out.content[0].text);
  assert.equal('guide' in payload, false);
});

test('不传 getSkill 也能正常工作', async () => {
  const tools = [{ name: 'weather_query', label: '天气', description: 'd', parameters: { type: 'object' } }];
  const help = capabilityHelp(() => tools, () => ({}));
  const out = await help.execute('1', { tool: 'weather_query' });
  assert.equal(out.isError, undefined);
});

test('工具不存在时返回错误，不伪造说明', async () => {
  const help = capabilityHelp(() => [], () => ({}), async () => 'SHOULD_NOT_APPEAR');
  const out = await help.execute('1', { tool: 'nope' });
  assert.equal(out.isError, true);
  assert.doesNotMatch(out.content[0].text, /SHOULD_NOT_APPEAR/);
});

test('分身也有说明，且讲清了什么时候不该派', async () => {
  const guide = await engine().skillFor('spawn_helper');
  assert.ok(guide, '新能力也要有 L2 说明');
  // Judgement beats feature: without when not to delegate the model delegates everything.
  assert.match(guide, /不派/);
  assert.match(guide, /专家型/);
  assert.match(guide, /最多十个/);
});

test('codex 的说明能读到，并且写了后端与模型的边界', async () => {
  const guide = await engine().skillFor('codex_task');
  assert.ok(guide, '应该有 codex 的说明');
  assert.match(guide, /backend/, '要讲清怎么选后端');
  assert.match(guide, /desktop/, '要讲清桌面端那条路');
  assert.match(guide, /model/, '要讲清模型怎么指定');
  assert.match(guide, /静默忽略|target: .existing|已有会话/, '要讲清模型什么时候不生效');
});

test('命令、电脑、定时都能读到各自的说明', async () => {
  const expectations = [
    ['run_command', /host/, '命令要讲清 sandbox 与 host 的区别'],
    ['desktop_begin_control', /辅助功能/, '电脑操作要讲清需要哪个系统权限'],
    ['schedule_task', /时区/, '定时任务要讲清时间必须带时区'],
  ];
  for (const [tool, needle, reason] of expectations) {
    const guide = await engine().skillFor(tool);
    assert.ok(guide, tool + ' 应该有说明');
    assert.match(guide, needle, reason);
  }
});

test('codex 说明里写了它是怎么找到 Codex 的', async () => {
  const guide = await engine().skillFor('codex_task');
  assert.match(guide, /ChatGPT 桌面版/, '要说明优先用桌面版自带的那份');
  assert.match(guide, /homebrew/, '要说明 homebrew 那份可能落后');
});
