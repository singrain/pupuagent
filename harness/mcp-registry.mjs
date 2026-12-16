/// Read-only access to the official MCP Registry.
///
/// Two jobs only: search keywords, fetch one entry. No caching or proxying — the registry
/// changes often.
///
/// Metadata only: no ratings, downloads or security audit. Trust is the user's call
/// after seeing the command or domain.

const BASE = 'https://registry.modelcontextprotocol.io/v0.1';
const TIMEOUT_MS = 10000;

/// Search needs at least three characters; shorter gets a 422.
export const MIN_QUERY = 3;

const trim = (value, max = 200) => String(value ?? '').trim().slice(0, max);

/// Extract how to connect from a registry record: prefer remote (no third-party
/// code on the user's machine).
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
    // Registry name is io.github.user/server; the last segment is the better id.
    suggestedId: (name.split('/').pop() || 'mcp')
      .toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'mcp',
    title: trim(server.title || name.split('/').pop(), 60),
    description: trim(server.description, 300),
    version: trim(server.version, 20),
    kind: remote ? 'remote' : pkg ? 'stdio' : null,
    source,
  };
}

/// Search keywords; returns trimmed entries. Errors on failure or too-short input.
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
    // Same URL published under several namespaces: dedupe by URL.
    const key = entry.source?.type === 'remote' ? entry.source.url : `${entry.registryName}:${entry.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(entry);
  }
  return items;
}

/// Fetch details by full name, to check the latest version.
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
