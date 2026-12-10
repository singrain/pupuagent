/// 社区 Skill 索引（skills.sh）的只读访问。
///
/// 和 mcp-registry.mjs 一样，只做搜索和取详情，不缓存。
///
/// 要说清的局限：
/// - 搜索接口只返回名字、来源、安装量，**没有描述**。想要描述得去详情页，而详情页
///   只有渲染后的 HTML，解析它比直接读 SKILL.md 更脆。
/// - 没有审核。这里的 installs 是唯一的判断依据。
/// - 正文在 GitHub 上，路径不固定（`<任意前缀>/<skillId>/SKILL.md`），
///   所以取详情时先列一次树。GitHub 未认证接口每小时 60 次，够一个人装东西用。

const SEARCH_BASE = 'https://skills.sh/api/search';
const GITHUB_API = 'https://api.github.com';
const RAW_BASE = 'https://raw.githubusercontent.com';
const TIMEOUT_MS = 12000;

/// 单个文件上限。SKILL.md 通常几 KB，超过这个数多半不是说明文档。
export const MAX_FILE_BYTES = 256 * 1024;
/// 一个 skill 的总大小上限。装的是说明和脚本，不是数据集。
export const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;

/// 允许下载的扩展名。二进制一律不收——我们装的是可读的东西。
const TEXT_EXT = new Set([
  '.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.toml',
  '.py', '.sh', '.bash', '.js', '.mjs', '.cjs', '.ts', '.rb', '.pl', '.ps1',
  '.html', '.css', '.csv',
]);

const trim = (value, max = 200) => String(value ?? '').trim().slice(0, max);

/// 搜索至少两个字符。太短会返回一大堆无关结果。
export const MIN_QUERY = 2;

/// 搜关键词。返回精简条目，连不上或参数太短都抛错，由调用方决定怎么提示。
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
      skillId,           // 目录名
      name: trim(row?.name || skillId, 80),
      installs: Number.isFinite(row?.installs) ? row.installs : null,
    });
  }
  return items;
}

/// 从 GitHub 树里找某个 skill 的目录。
/// 路径不固定（有 plugins/x/skills/y/ 也有直接的 y/），所以按后缀匹配。
export function locateSkillDir(tree, skillId) {
  const target = `/${skillId}/SKILL.md`;
  const hit = tree.find(entry => entry.type === 'blob' && String(entry.path).endsWith(target));
  if (!hit) return null;
  return String(hit.path).slice(0, -'SKILL.md'.length).replace(/\/$/, '');
}

const extOf = path => {
  const dot = String(path).lastIndexOf('.');
  return dot < 0 ? '' : String(path).slice(dot).toLowerCase();
};

/// 取一个 skill 的完整内容：列树、挑文件、逐个下载。
///
/// 拒绝的东西（都抛错，不静默跳过）：
/// - 找不到 SKILL.md
/// - 目录里没有可下载的文本文件
/// - 单文件或总量超限
export async function fetchSkillBundle(source, skillId, { fetchImpl = fetch } = {}) {
  const repo = trim(source, 160);
  const name = trim(skillId, 80);
  if (!repo || !name) throw new Error('SKILL_BAD_ID');
  // 仓库名和目录名都要是 owner/repo、[a-z0-9-] 这种形状，避免拼出奇怪的 URL。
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

  const dir = locateSkillDir(tree, name);
  if (!dir) throw new Error('SKILL_NOT_FOUND');

  // 目录下的全部文件，去掉超大的和不是文本的。
  const wanted = tree.filter(entry =>
    entry.type === 'blob'
    && String(entry.path).startsWith(`${dir}/`)
    && TEXT_EXT.has(extOf(entry.path))
    && Number(entry.size ?? 0) <= MAX_FILE_BYTES);

  if (!wanted.some(entry => entry.path === `${dir}/SKILL.md`)) throw new Error('SKILL_NOT_FOUND');
  const total = wanted.reduce((sum, entry) => sum + Number(entry.size ?? 0), 0);
  if (total > MAX_BUNDLE_BYTES) throw new Error('SKILL_TOO_LARGE');

  const files = [];
  for (const entry of wanted) {
    const relative = String(entry.path).slice(dir.length + 1);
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
    // 装之前给用户看的清单。有脚本要单独标出来。
    listing: files.map(file => ({
      path: file.path,
      bytes: Buffer.byteLength(file.text, 'utf8'),
      script: /\.(py|sh|bash|js|mjs|cjs|ts|rb|pl|ps1)$/i.test(file.path),
    })),
  };
}
