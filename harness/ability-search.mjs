/// 一个搜索框，两个源。
///
/// 用户不需要知道 MCP 和 Skill 的区别，所以搜索也只给一份结果列表。
/// 每一条带 kind，界面上标一行小字就够了。
///
/// 关键约束：**一个源挂了不能拖垮另一个**。用 allSettled，各自失败就返回空，
/// 只显示能查到的那部分——搜不到东西比"搜索失败"更接近事实。

import { searchRegistry, MIN_QUERY as MCP_MIN } from './mcp-registry.mjs';
import { searchSkills, MIN_QUERY as SKILL_MIN } from './skills-registry.mjs';

/// 两个源里门槛高的那个。低于它谁都查不了。
export const MIN_QUERY = Math.max(MCP_MIN, SKILL_MIN);

const lower = value => String(value ?? '').toLowerCase();

/// 相关度打分：名字完全匹配 > 名字包含 > 描述包含。
/// 同分时 MCP 在前——它能一键装，对用户更有用。
function score(item, term) {
  const t = lower(term);
  const name = lower(item.title || item.name);
  if (name === t) return 3;
  if (name.includes(t)) return 2;
  if (lower(item.description).includes(t)) return 1;
  return 0;
}

const normalizeMcp = entry => ({
  kind: 'mcp',
  id: `mcp:${entry.suggestedId}`,
  title: entry.title || entry.registryName,
  description: entry.description || '',
  installs: null,
  // 装的时候要用
  registryName: entry.registryName,
  suggestedId: entry.suggestedId,
  version: entry.version,
  source: entry.source,
});

const normalizeSkill = entry => ({
  kind: 'skill',
  id: `skill:${entry.id}`,
  title: entry.name,
  // skills.sh 的搜索接口不给描述，只有详情页有渲染后的 HTML。
  // 硬编一句比留空诚实：用户知道这里本来就没有说明。
  description: '',
  installs: entry.installs,
  repo: entry.source,
  skillId: entry.skillId,
});

/// 搜两个源，合并成一份。
///
/// 返回 { results, failed }：failed 里是没查成功的源，界面上可以用来
/// 解释"为什么只有一种结果"，但不要弹错误——用户要的是能用的东西。
export async function searchAbilities(query, { fetchImpl = fetch } = {}) {
  const term = String(query ?? '').trim();
  if (term.length < MIN_QUERY) throw new Error('SEARCH_QUERY_TOO_SHORT');

  const [mcpResult, skillResult] = await Promise.allSettled([
    searchRegistry(term, { fetchImpl }),
    searchSkills(term, { fetchImpl }),
  ]);

  const failed = [];
  const merged = [];
  if (mcpResult.status === 'fulfilled') merged.push(...mcpResult.value.map(normalizeMcp));
  else failed.push('mcp');
  if (skillResult.status === 'fulfilled') merged.push(...skillResult.value.map(normalizeSkill));
  else failed.push('skill');

  // 两个源都没查通，说明是网络问题，这时候该报错而不是假装没结果。
  if (failed.length === 2) throw new Error('SEARCH_UNREACHABLE');

  merged.sort((a, b) => {
    const diff = score(b, term) - score(a, term);
    if (diff !== 0) return diff;
    if (a.kind !== b.kind) return a.kind === 'mcp' ? -1 : 1;
    return (b.installs ?? 0) - (a.installs ?? 0);
  });

  return { results: merged, failed };
}
