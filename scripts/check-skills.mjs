#!/usr/bin/env node
// Check that abilities and guides match up.
//
// Why: I forgot the rule once in the same session I wrote it.
// A build error beats a reminder.
//
// Rule: every ability in the ability centre has a guide in skills/ or an EXEMPT
// entry with a reason; otherwise red.

import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Abilities needing no separate guide: one sentence covers them.
// Reasons required in EXEMPT, or it becomes a backdoor.
const EXEMPT = new Map([
  ['memory', '四个工具的名字和参数已经说明了用途，没有跨步骤流程'],
  ['files', '读写改搜各自独立，参数 schema 够用'],
  ['commands', '有 skills/commands.md'],
  ['network', '天气、搜索、读网页各管一件事'],
  ['desktop', '有 skills/desktop.md'],
  ['codex', '有 skills/codex.md'],
  ['scheduler', '有 skills/scheduler.md'],
  ['mcp', '有 skills/mcp.md'],
  ['spaces', '有 skills/spaces.md'],
  ['skills', '有 skills/skill.md'],
  ['plan', '有 skills/plan.md'],
  ['helper', '有 skills/helper.md'],
  ['dream', '有 skills/dream.md'],
  ['judge', '有 skills/judge.md'],
  ['live', '有 skills/live.md'],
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
    // Declared guides must exist and be wired in skillFor.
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

// Conversely, a file nobody references is probably a leftover rename.
for (const file of skillFiles) {
  if (!referenced.has(file)) problems.push(`skills/${file} 没有任何工具映射到它，读了也是白读`);
}

if (problems.length) {
  console.error('能力与说明对不上：');
  for (const line of problems) console.error('  - ' + line);
  process.exit(1);
}
console.log(`能力说明检查通过：${abilityIds.length} 个能力，${skillFiles.length} 份说明`);
