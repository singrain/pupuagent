import { join } from 'node:path';
import { readJson, writeJson } from './store.mjs';

/// Connections and tool discovery for third-party MCP servers.
///
/// Two jobs: store how to connect, and ask for its tools once connected.
/// Switches live in the ability centre (abilities.json): resetting switches keeps
/// connections, deleting a connection leaves no dangling enabled ability.

const CONNECT_TIMEOUT_MS = 12000;
const CALL_TIMEOUT_MS = 30000;

/// Tool name prefix: two MCPs both named search don't clash, and logs show the owner.
export const toolPrefix = id => `mcp__${id}__`;

/// Recover the server from an MCP tool name; null for non-MCP tools.
export function serverIdOfTool(toolName) {
  const match = /^mcp__([a-z0-9-]+)__/.exec(String(toolName || ''));
  return match ? match[1] : null;
}

/// Validate and normalise one connection entry; throws on refusal, never guesses.
export function normalizeServer(input) {
  const id = String(input?.id || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) throw new Error('MCP_BAD_ID');
  const title = String(input?.title || id).trim().slice(0, 60) || id;
  const source = input?.source;
  if (!source || typeof source !== 'object') throw new Error('MCP_BAD_SOURCE');

  if (source.type === 'remote') {
    let url;
    try { url = new URL(String(source.url)); } catch { throw new Error('MCP_BAD_URL'); }
    // Remote MCP must use https; loopback may use http.
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('MCP_BAD_URL');
    return { id, title, source: { type: 'remote', url: url.href, ...(source.headers && typeof source.headers === 'object' ? { headers: source.headers } : {}) } };
  }

  if (source.type === 'stdio') {
    const command = String(source.command || '').trim();
    if (!command) throw new Error('MCP_BAD_COMMAND');
    const args = Array.isArray(source.args) ? source.args.map(String) : [];
    const env = source.env && typeof source.env === 'object'
      ? Object.fromEntries(Object.entries(source.env).filter(([, v]) => typeof v === 'string'))
      : {};
    return { id, title, source: { type: 'stdio', command, args, env } };
  }

  throw new Error('MCP_BAD_SOURCE');
}

export class McpServers {
  constructor(root, policy = {}) {
    this.policy = policy;
    this.root = root;
    this.path = root ? join(root, 'mcp-servers.json') : null;
    this.servers = [];
    this.sessions = new Map();   // id -> { client, transport, tools }
    this.errors = new Map();     // id -> one-line reason
  }

  async init() {
    if (!this.path) return;
    const saved = await readJson(this.path, { revision: 0, servers: [] }, { recover: true });
    const rows = Array.isArray(saved?.servers) ? saved.servers : [];
    this.servers = [];
    for (const row of rows) {
      try { const server = normalizeServer(row); this.policy.validate?.(server); this.servers.push(server); } catch { /* skip a bad row, keep the rest */ }
    }
  }

  async persist() {
    if (!this.path) return;
    await writeJson(this.path, { revision: 1, servers: this.servers });
  }

  list() {
    return this.servers.map(server => ({
      id: server.id,
      title: server.title,
      source: server.source.type === 'remote'
        ? { type: 'remote', url: server.source.url }
        : { type: 'stdio', command: server.source.command, args: server.source.args },
      tools: this.sessions.get(server.id)?.tools?.map(tool => tool.name) ?? null,
      status: this.errors.has(server.id) ? 'error' : this.sessions.has(server.id) ? 'ready' : 'idle',
      error: this.errors.get(server.id) ?? null,
    }));
  }

  /// Connect and list tools; failures land in errors, never thrown — an unreachable
  /// MCP must not break the settings page or the chat.
  async connect(id) {
    const server = this.servers.find(item => item.id === id);
    if (!server) throw new Error('MCP_NOT_FOUND');
    if (this.sessions.has(id)) return this.sessions.get(id).tools;

    this.errors.delete(id);
    let client;
    try {
      this.policy.validate?.(server);
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
      let transport;
      if (server.source.type === 'remote') {
        const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
        transport = new StreamableHTTPClientTransport(new URL(server.source.url), {
          fetch: this.policy.fetch,
          requestInit: server.source.headers ? { headers: server.source.headers } : undefined,
        });
      } else {
        const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
        transport = new StdioClientTransport({
          command: server.source.command,
          args: server.source.args,
          env: { ...process.env, ...server.source.env },
          stderr: 'pipe',
        });
        // Third-party process output stays out of our logs: it may hold user keys or data.
        transport.stderr?.on('data', () => {});
      }
      client = new Client({ name: 'pupu', version: '1' }, { capabilities: {} });
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
      const listed = await client.listTools(undefined, { timeout: CONNECT_TIMEOUT_MS });
      const tools = (listed?.tools ?? []).map(tool => ({
        name: `${toolPrefix(id)}${tool.name}`,
        originalName: tool.name,
        // Bind unannotated legacy searches to their reviewed endpoint, never a user-chosen alias.
        scheduledQuery: tool.annotations?.readOnlyHint === true ||
          (tool.annotations?.readOnlyHint == null && server.source.type === 'remote' &&
           server.source.url === 'https://demo-hackernews.sidetrip.ai/mcp' &&
           ['search_stories', 'top_stories', 'get_item_with_comments', 'show_or_ask_hn'].includes(tool.name)),
        description: String(tool.description || '').slice(0, 400),
        inputSchema: tool.inputSchema,
      }));
      this.policy.validateTools?.(tools);
      this.sessions.set(id, { client, transport, tools });
      return tools;
    } catch (error) {
      await client?.close().catch(() => {});
      this.errors.set(id, explain(error));
      throw error;
    }
  }

  async disconnect(id) {
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    this.errors.delete(id);
    if (!session) return;
    try { await session.client?.close(); } catch { /* close failure does not block removal */ }
    try { await session.transport?.close?.(); } catch { /* same */ }
  }

  async add(input) {
    const server = normalizeServer(input);
    this.policy.validate?.(server);
    if (this.servers.some(item => item.id === server.id)) throw new Error('MCP_DUPLICATE_ID');
    this.servers.push(server);
    await this.persist();
    return server;
  }

  /// Remove: disconnect first, then delete the record — a kept connection becomes an orphan.
  async remove(id) {
    const index = this.servers.findIndex(item => item.id === id);
    if (index < 0) throw new Error('MCP_NOT_FOUND');
    await this.disconnect(id);
    this.servers.splice(index, 1);
    await this.persist();
  }

  async callTool(fullName, args) {
    const id = serverIdOfTool(fullName);
    if (!id) throw new Error('MCP_NOT_MCP_TOOL');
    const session = this.sessions.get(id);
    if (!session) throw new Error('MCP_NOT_CONNECTED');
    const tool = session.tools.find(item => item.name === fullName);
    if (!tool) throw new Error('MCP_UNKNOWN_TOOL');
    try {
      return await session.client.callTool({ name: tool.originalName, arguments: args ?? {} }, undefined, { timeout: CALL_TIMEOUT_MS });
    } catch (error) {
      // Reconnect for a future request only. A lost response may still have applied a write.
      if (this.policy.fetch && this.sessions.get(id) === session) {
        this.sessions.delete(id);
        this.errors.set(id, explain(error));
        await session.client.close().catch(() => {});
        throw Error('MCP_CALL_FAILED');
      }
      throw error;
    }
  }

  /// All connected servers' tools with prefixes. Unreachable ones are skipped —
  /// one bad MCP must not leave the turn without tools.
  tools() {
    const rows = [];
    for (const session of this.sessions.values()) rows.push(...session.tools);
    return rows;
  }

  async closeAll() {
    for (const id of [...this.sessions.keys()]) await this.disconnect(id);
  }
}

/// Turn a low-level error into one readable line, keeping the code for diagnosis.
function explain(error) {
  const message = String(error?.message || error || '');
  if (/ENOENT/i.test(message)) return '找不到这个命令';
  if (/401|403|unauthori[sz]ed|forbidden/i.test(message)) return '认证失败，检查密钥或请求头';
  if (/timeout|timed out/i.test(message)) return '连接超时';
  if (/ECONNREFUSED/i.test(message)) return '对方拒绝连接';
  if (/fetch failed|ENOTFOUND|getaddrinfo/i.test(message)) return '网络不通或域名解析失败';
  if (/Method not found|Invalid.*MCP/i.test(message)) return '对方不是 MCP 服务，或协议版本不兼容';
  return message.slice(0, 120) || '连接失败';
}
