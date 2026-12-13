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
  // 判断比功能重要：没写清楚「什么时候别派」，模型就会什么都往外派。
  assert.match(guide, /不派/);
  assert.match(guide, /专家型/);
  assert.match(guide, /最多三个/);
});
