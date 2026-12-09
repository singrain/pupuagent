/// 官方 MCP Registry 的只读访问。
///
/// 只做两件事：搜关键词、取一条的详情。不缓存、不代理——注册表随时在更新，
/// 缓存反而会让用户看到过期的装法。
///
/// 局限要说清：这里只有元数据，没有评分、下载量或安全审计。装不装、信不信，
/// 取决于用户看了命令或域名之后的判断。

const BASE = 'https://registry.modelcontextprotocol.io/v0.1';
const TIMEOUT_MS = 10000;

/// 搜索至少三个字符，少于这个数服务端直接 422。
export const MIN_QUERY = 3;

const trim = (value, max = 200) => String(value ?? '').trim().slice(0, max);

/// 从一条 registry 记录里抽出"怎么连"。
/// 优先远程：不涉及在用户机器上跑第三方代码，风险低一档。
export function describeServer(entry) {
  const server = entry?.server ?? entry ?? {};
  const name = trim(server.name, 120);
  const remotes = Array.isArray(server.remotes) ? server.remotes : [];
  const remote = remotes.find(item => item && typeof item.url === 'string');
  const packages = Array.isArray(server.packages) ? server.packages : [];
  const pkg = packages.find(item => item && item.registryType === 'npm' && item.identifier);

  const source = remote
    ? { type: 'remote', url: remote.url }
    : pkg
      ? {
          type: 'stdio',
          command: pkg.runtimeHint === 'npx' || pkg.registryType === 'npm' ? 'npx' : 'npx',
          args: ['-y', pkg.identifier, ...(pkg.packageArguments ?? []).map(arg => String(arg.value ?? arg))],
        }
      : null;

  return {
    registryName: name,
    // registry 的 name 是 `io.github.user/server` 形式，末段更适合当标识。
    suggestedId: (name.split('/').pop() || 'mcp')
      .toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'mcp',
    title: trim(server.title || name.split('/').pop(), 60),
    description: trim(server.description, 300),
    version: trim(server.version, 20),
    kind: remote ? 'remote' : pkg ? 'stdio' : null,
    source,
  };
}

/// 搜关键词。返回精简后的条目，连不上或参数太短都抛错，由调用方决定怎么提示。
export async function searchRegistry(query, { fetchImpl = fetch } = {}) {
  const term = trim(query, 100);
  if (term.length < MIN_QUERY) throw new Error('REGISTRY_QUERY_TOO_SHORT');

  let response;
  try {
    response = await fetchImpl(`${BASE}/servers?search=${encodeURIComponent(term)}&version=latest`, {
      headers: { Accept: 'application/json', 'User-Agent': 'pupu' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('REGISTRY_UNREACHABLE');
  }
  if (!response.ok) throw new Error(`REGISTRY_HTTP_${response.status}`);

  let payload;
  try { payload = await response.json(); } catch { throw new Error('REGISTRY_BAD_JSON'); }
  const rows = Array.isArray(payload?.servers) ? payload.servers : [];

  const seen = new Set();
  const items = [];
  for (const row of rows) {
    const entry = describeServer(row);
    // 同一个地址常被多个命名空间重复发布，按 URL 去重，免得列表看起来像刷屏。
    const key = entry.source?.type === 'remote' ? entry.source.url : `${entry.registryName}:${entry.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(entry);
  }
  return items;
}

/// 按完整名称取详情。搜到了但想核对最新版本时用。
export async function fetchRegistryEntry(name, { fetchImpl = fetch } = {}) {
  const trimmed = trim(name, 160);
  if (!trimmed) throw new Error('REGISTRY_BAD_NAME');
  let response;
  try {
    response = await fetchImpl(`${BASE}/servers/${encodeURIComponent(trimmed)}/versions/latest`, {
      headers: { Accept: 'application/json', 'User-Agent': 'pupu' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('REGISTRY_UNREACHABLE');
  }
  if (!response.ok) throw new Error(`REGISTRY_HTTP_${response.status}`);
  const payload = await response.json().catch(() => { throw new Error('REGISTRY_BAD_JSON'); });
  return describeServer(payload);
}
