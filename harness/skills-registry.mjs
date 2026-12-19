/// Read-only access to the community skill index (skills.sh).
///
/// Like mcp-registry.mjs: search and detail only, no cache.
///
/// Limits worth stating:
/// - Search returns name, source and install count only — **no description**. Details
///   mean a rendered HTML page, riskier to parse than reading SKILL.md.
/// - No moderation: installs is the only signal.
/// - Bodies live on GitHub at an arbitrary prefix (`<prefix>/<skillId>/SKILL.md`),
///   so details list the tree first. Unauthenticated GitHub allows 60 calls/hour.

const SEARCH_BASE = 'https://skills.sh/api/search';
const GITHUB_API = 'https://api.github.com';
const RAW_BASE = 'https://raw.githubusercontent.com';
const TIMEOUT_MS = 12000;

/// Per-file cap. A SKILL.md is usually a few KB; bigger is probably not docs.
export const MAX_FILE_BYTES = 256 * 1024;
/// Total size cap for a skill: docs and scripts, not datasets.
export const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;

/// Allowed extensions. No binaries — we install readable things.
const TEXT_EXT = new Set([
  '.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.toml',
  '.py', '.sh', '.bash', '.js', '.mjs', '.cjs', '.ts', '.rb', '.pl', '.ps1',
  '.html', '.css', '.csv',
]);

const trim = (value, max = 200) => String(value ?? '').trim().slice(0, max);

/// Search needs at least two characters; shorter returns noise.
export const MIN_QUERY = 2;

/// Search keyword: returns slim entries; offline or too-short throws, leave messaging to the caller.
export async function searchSkills(query, { fetchImpl = fetch } = {}) {
  const term = trim(query, 100);
  if (term.length < MIN_QUERY) throw new Error('SKILLS_QUERY_TOO_SHORT');

  let response;
  try {
    response = await fetchImpl(`${SEARCH_BASE}?q=${encodeURIComponent(term)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'pupu' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('SKILLS_UNREACHABLE');
  }
  if (!response.ok) throw new Error(`SKILLS_HTTP_${response.status}`);

  let payload;
  try { payload = await response.json(); } catch { throw new Error('SKILLS_BAD_JSON'); }
  const rows = Array.isArray(payload?.skills) ? payload.skills : [];

  const seen = new Set();
  const items = [];
  for (const row of rows) {
    const id = trim(row?.id, 200);
    const source = trim(row?.source, 160);
    const skillId = trim(row?.skillId, 80);
    if (!id || !source || !skillId) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      source,            // owner/repo
      skillId,           // directory name
      name: trim(row?.name || skillId, 80),
      installs: Number.isFinite(row?.installs) ? row.installs : null,
    });
  }
  return items;
}

/// Find a skill's directory in the GitHub tree. Paths vary (plugins/x/skills/y or y),
/// so match by suffix.
export function locateSkillDir(tree, skillId) {
  const target = `/${skillId}/SKILL.md`;
  if (tree.some(entry => entry.type === 'blob' && entry.path === target.slice(1))) return skillId;
  const hit = tree.find(entry => entry.type === 'blob' && String(entry.path).endsWith(target));
  if (!hit) return null;
  return String(hit.path).slice(0, -'SKILL.md'.length).replace(/\/$/, '');
}

const extOf = path => {
  const dot = String(path).lastIndexOf('.');
  return dot < 0 ? '' : String(path).slice(dot).toLowerCase();
};

/// Fetch a skill's full content: list the tree, pick files, download each.
///
/// Refuses (throws, never silently skips): no SKILL.md, no downloadable text files,
/// or single/total size over the limit.
export async function fetchSkillBundle(source, skillId, { fetchImpl = fetch } = {}) {
  const repo = trim(source, 160);
  const name = trim(skillId, 80);
  if (!repo || !name) throw new Error('SKILL_BAD_ID');
  // Repo and directory names must be owner/repo and [a-z0-9-] to avoid building odd URLs.
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('SKILL_BAD_ID');
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error('SKILL_BAD_ID');

  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'pupu' };
  let treeResponse;
  try {
    treeResponse = await fetchImpl(`${GITHUB_API}/repos/${repo}/git/trees/HEAD?recursive=1`, {
      headers, signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('SKILL_UNREACHABLE');
  }
  if (treeResponse.status === 404) throw new Error('SKILL_REPO_NOT_FOUND');
  if (treeResponse.status === 403) throw new Error('SKILL_RATE_LIMITED');
  if (!treeResponse.ok) throw new Error(`SKILL_HTTP_${treeResponse.status}`);

  const tree = (await treeResponse.json().catch(() => { throw new Error('SKILL_BAD_JSON'); }))?.tree;
  if (!Array.isArray(tree)) throw new Error('SKILL_BAD_JSON');

  const found = locateSkillDir(tree, name);
  // Standalone repositories put the entry at the root. Never substitute it for a missing sibling.
  const dir = found ?? (repo.split('/')[1].toLowerCase() === name ? '' : null);
  if (dir === null) throw new Error('SKILL_NOT_FOUND');

  // All files under the directory, minus oversized and non-text ones.
  const prefix = dir ? dir + '/' : '';
  const wanted = tree.filter(entry =>
    entry.type === 'blob'
    && (prefix ? String(entry.path).startsWith(prefix) : /^(SKILL\.md$|(?:scripts|references|assets|templates)\/)/.test(entry.path))
    && TEXT_EXT.has(extOf(entry.path))
    && Number(entry.size ?? 0) <= MAX_FILE_BYTES);

  if (!wanted.some(entry => entry.path === `${prefix}SKILL.md`)) throw new Error('SKILL_NOT_FOUND');
  const total = wanted.reduce((sum, entry) => sum + Number(entry.size ?? 0), 0);
  if (total > MAX_BUNDLE_BYTES) throw new Error('SKILL_TOO_LARGE');

  const files = [];
  for (const entry of wanted) {
    const relative = String(entry.path).slice(prefix.length);
    let fileResponse;
    try {
      fileResponse = await fetchImpl(`${RAW_BASE}/${repo}/HEAD/${entry.path}`, {
        headers: { 'User-Agent': 'pupu' }, signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error('SKILL_UNREACHABLE');
    }
    if (!fileResponse.ok) throw new Error(`SKILL_HTTP_${fileResponse.status}`);
    const text = await fileResponse.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw new Error('SKILL_TOO_LARGE');
    files.push({ path: relative, text });
  }

  return {
    source: repo,
    skillId: name,
    files,
    // Pre-install list for the user; scripts are flagged separately.
    listing: files.map(file => ({
      path: file.path,
      bytes: Buffer.byteLength(file.text, 'utf8'),
      script: /\.(py|sh|bash|js|mjs|cjs|ts|rb|pl|ps1)$/i.test(file.path),
    })),
  };
}
