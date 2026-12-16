/// One search box, two sources.
///
/// Users needn't know MCP from skills, so search returns one list; each entry carries
/// kind for a small label.
///
/// Key constraint: **one source failing must not sink the other**. allSettled, empty on
/// failure — showing what was found is truer than an error.

import { searchRegistry, MIN_QUERY as MCP_MIN } from './mcp-registry.mjs';
import { searchSkills, MIN_QUERY as SKILL_MIN } from './skills-registry.mjs';

/// The stricter threshold of the two sources; below it neither can search.
export const MIN_QUERY = Math.max(MCP_MIN, SKILL_MIN);

const lower = value => String(value ?? '').toLowerCase();

/// Relevance: exact name > name contains > description contains. Ties favour MCP
/// (one-click install).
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
  // Needed when installing
  registryName: entry.registryName,
  suggestedId: entry.suggestedId,
  version: entry.version,
  source: entry.source,
});

const normalizeSkill = entry => ({
  kind: 'skill',
  id: `skill:${entry.id}`,
  title: entry.name,
  // The skills.sh search API gives no description (only the detail page's HTML does):
  // a fixed line is more honest than blank.
  description: '',
  installs: entry.installs,
  repo: entry.source,
  skillId: entry.skillId,
});

/// Search both sources and merge into one list.
///
/// Returns { results, failed }: failed lists the sources that errored — the UI can explain
/// why only one kind, but must not pop an error.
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

  // Both sources failed: that's a network problem — throw instead of pretending empty.
  if (failed.length === 2) throw new Error('SEARCH_UNREACHABLE');

  merged.sort((a, b) => {
    const diff = score(b, term) - score(a, term);
    if (diff !== 0) return diff;
    if (a.kind !== b.kind) return a.kind === 'mcp' ? -1 : 1;
    return (b.installs ?? 0) - (a.installs ?? 0);
  });

  return { results: merged, failed };
}
