import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateToolArguments } from '@earendil-works/pi-ai';
const require = createRequire(import.meta.url);
const base = dirname(require.resolve('@amaster.ai/pi-computer-use/package.json'));
// Pinned upstream schemas, groups and result projection are reused, not hand-copied.
export const catalog = (await import(pathToFileURL(join(base, 'dist/generated/cua-driver-tools.js')))).default;
export const { CORE_TOOLS, TOOL_GROUPS } = await import(pathToFileURL(join(base, 'dist/tool-groups.js')));
export const { toPiToolResult } = await import(pathToFileURL(join(base, 'dist/tool-result.js')));
const byName = new Map(catalog.tools.map(tool => [tool.name, tool]));
export function catalogReadOnly(name) { return byName.get(name)?.annotations?.readOnlyHint === true; }
export function catalogArguments(name, args) {
  const tool = byName.get(name);
  if (!tool || !args || Array.isArray(args) || typeof args !== 'object') throw new Error('未知电脑工具或参数不是对象，请先查询 desktop_tools。');
  if (Buffer.byteLength(JSON.stringify(args)) > 100000) throw new Error('电脑工具参数过大。');
  try { return validateToolArguments({ name, parameters: tool.inputSchema }, { name, arguments: args }); }
  catch { throw new Error(`参数不符合 ${name} 的组件定义，请查询 desktop_tools({name:"${name}"})，本次未执行。`); }
}
export function discover({ name, group } = {}) {
  if (name) {
    const tool = byName.get(name); if (!tool) throw new Error('没有这个电脑工具。');
    return { driverVersion: catalog.driverVersion, name, description: tool.description, parameters: tool.inputSchema };
  }
  const names = group === 'core' ? CORE_TOOLS : group ? TOOL_GROUPS[group]?.tools : catalog.tools.map(t => t.name);
  if (!names) throw new Error('没有这个工具分组。');
  return { count: catalog.tools.length, groups: ['core', ...Object.keys(TOOL_GROUPS)], tools: names.map(n => ({ name: n, description: byName.get(n)?.description.slice(0, 220) })) };
}
export const browserTools = new Set(TOOL_GROUPS.browser.tools);

export const { SanitizingJsonSchemaValidator } = await import(pathToFileURL(join(base, 'dist/mcp-client.js')));
