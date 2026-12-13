#!/usr/bin/env node
// 检查「能力 ↔ 说明」是否对得上。
//
// 为什么要有这个：规则写进记忆也会忘，我就在写下规则的同一次会话里漏做过一次。
// 让构建直接报错，比提醒自己「别忘了」可靠。
//
// 规则：能力中心里每一个能力，要么在 skills/ 有对应说明，要么在 EXEMPT 里
// 写明为什么不需要。新增能力不在这两边，这条就红。

import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// 不需要独立说明的能力：一句话就能说清怎么用。
// 加进来要写理由，不能只是列个名字——否则这个清单会变成绕过检查的后门。
const EXEMPT = new Map([
  ['memory', '四个工具的名字和参数已经说明了用途，没有跨步骤流程'],
  ['files', '读写改搜各自独立，参数 schema 够用'],
  ['commands', 'run_command 的描述已经把沙箱、host、授权讲完了'],
  ['network', '天气、搜索、读网页各管一件事'],
  ['desktop', 'desktop_tools 本身就是逐项发现，再来一份说明会重复'],
  ['codex', '委托和查询是两步直线流程'],
  ['scheduler', '建任务、查任务、取消任务，参数即语义'],
  ['mcp', '有 skills/mcp.md'],
  ['spaces', '有 skills/spaces.md'],
  ['skills', '有 skills/skill.md'],
  ['plan', '有 skills/plan.md'],
  ['helper', '有 skills/helper.md'],
  ['dream', '有 skills/dream.md'],
  ['judge', '有 skills/judge.md'],
]);

const source = await readFile(join(root, 'harness/channels/ability-center.mjs'), 'utf8');
const abilityIds = [...source.matchAll(/\{ id: '([a-z-]+)', title:/g)].map(m => m[1]);
if (!abilityIds.length) {
  console.error('没解析出任何能力，检查 ability-center.mjs 的写法是否变了');
  process.exit(1);
}

const skillFiles = (await readdir(join(root, 'harness/skills'))).filter(name => name.endsWith('.md'));
const covered = new Set();
for (const name of skillFiles) {
  const text = await readFile(join(root, 'harness/skills', name), 'utf8');
  covered.add(name);
}

const engineSource = await readFile(join(root, 'harness/agent/pi-engine.mjs'), 'utf8');
const tableBlock = engineSource.match(/const table = \{([\s\S]*?)\};/);
const mappedFiles = tableBlock ? [...tableBlock[1].matchAll(/'([a-z-]+\.md)'/g)].map(m => m[1]) : [];
const referenced = new Set(mappedFiles);

const problems = [];
for (const id of abilityIds) {
  if (EXEMPT.has(id)) {
    // 声明了说明的，必须真的有文件，而且必须在 skillFor 里挂上。
    const declared = EXEMPT.get(id);
    if (declared.startsWith('有 skills/')) {
      const file = declared.replace('有 skills/', '');
      if (!covered.has(file)) problems.push(`能力 ${id} 声称有 ${file}，但 harness/skills/ 里没有`);
      if (!referenced.has(file)) problems.push(`能力 ${id} 的 ${file} 没有挂在 skillFor 的映射表里，永远读不到`);
    }
    continue;
  }
  problems.push(`能力 ${id} 既没有说明，也没有在 check-skills.mjs 的 EXEMPT 里写理由`);
}

// 反过来：有文件但没人引用的，多半是改名或删能力时忘了清。
for (const file of skillFiles) {
  if (!referenced.has(file)) problems.push(`skills/${file} 没有任何工具映射到它，读了也是白读`);
}

if (problems.length) {
  console.error('能力与说明对不上：');
  for (const line of problems) console.error('  - ' + line);
  process.exit(1);
}
console.log(`能力说明检查通过：${abilityIds.length} 个能力，${skillFiles.length} 份说明`);
