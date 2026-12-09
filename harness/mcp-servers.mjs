import { join } from 'node:path';
import { readJson, writeJson } from './store.mjs';

/// 第三方 MCP 服务器的连接与工具探测。
///
/// 只做两件事：把"怎么连"存下来，连上之后问它有哪些工具。
/// 开关不在这里——那是能力中心的事（abilities.json），两边分开存：
/// 重置开关不会丢连接信息，删连接也不会留下一个开着但连不上的能力。

const CONNECT_TIMEOUT_MS = 12000;
const CALL_TIMEOUT_MS = 30000;

/// 工具名前缀。加了它，两个 MCP 都叫 search 也不会打架，
/// 日志里也能一眼看出这次调用属于哪个服务。
export const toolPrefix = id => `mcp__${id}__`;

/// 从 MCP 工具名反推属于哪个服务；不是 MCP 工具就返回 null。
export function serverIdOfTool(toolName) {
  const match = /^mcp__([a-z0-9-]+)__/.exec(String(toolName || ''));
  return match ? match[1] : null;
}

/// 校验并规整一条连接信息。抛错即拒绝，不猜。
export function normalizeServer(input) {
  const id = String(input?.id || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) throw new Error('MCP_BAD_ID');
  const title = String(input?.title || id).trim().slice(0, 60) || id;
  const source = input?.source;
  if (!source || typeof source !== 'object') throw new Error('MCP_BAD_SOURCE');

  if (source.type === 'remote') {
    let url;
    try { url = new URL(String(source.url)); } catch { throw new Error('MCP_BAD_URL'); }
    // 远程 MCP 必须走 https；本机回环允许 http。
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
  constructor(root) {
    this.root = root;
    this.path = root ? join(root, 'mcp-servers.json') : null;
    this.servers = [];
    this.sessions = new Map();   // id -> { client, transport, tools }
    this.errors = new Map();     // id -> 一句话原因
  }

  async init() {
    if (!this.path) return;
    const saved = await readJson(this.path, { revision: 0, servers: [] }, { recover: true });
    const rows = Array.isArray(saved?.servers) ? saved.servers : [];
    this.servers = [];
    for (const row of rows) {
      try { this.servers.push(normalizeServer(row)); } catch { /* 单条坏了就跳过，不拖垮整张表 */ }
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

  /// 连上去并列出工具。失败只记在 errors 里，不抛给调用方——
  /// 一个连不上的 MCP 不该让设置页或对话崩掉。
  async connect(id) {
    const server = this.servers.find(item => item.id === id);
    if (!server) throw new Error('MCP_NOT_FOUND');
    if (this.sessions.has(id)) return this.sessions.get(id).tools;

    this.errors.delete(id);
    try {
      const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
      let transport;
      if (server.source.type === 'remote') {
        const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
        transport = new StreamableHTTPClientTransport(new URL(server.source.url), {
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
        // 第三方进程的输出不进我们的日志：里面可能有用户的密钥或数据。
        transport.stderr?.on('data', () => {});
      }
      const client = new Client({ name: 'pupu', version: '1' }, { capabilities: {} });
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
      const listed = await client.listTools(undefined, { timeout: CONNECT_TIMEOUT_MS });
      const tools = (listed?.tools ?? []).map(tool => ({
        name: `${toolPrefix(id)}${tool.name}`,
        originalName: tool.name,
        description: String(tool.description || '').slice(0, 400),
        inputSchema: tool.inputSchema,
      }));
      this.sessions.set(id, { client, transport, tools });
      return tools;
    } catch (error) {
      this.errors.set(id, explain(error));
      throw error;
    }
  }

  async disconnect(id) {
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    this.errors.delete(id);
    if (!session) return;
    try { await session.client?.close(); } catch { /* 关不掉也不影响移除 */ }
    try { await session.transport?.close?.(); } catch { /* 同上 */ }
  }

  async add(input) {
    const server = normalizeServer(input);
    if (this.servers.some(item => item.id === server.id)) throw new Error('MCP_DUPLICATE_ID');
    this.servers.push(server);
    await this.persist();
    return server;
  }

  /// 移除：先断开，再删记录。留着连接会变成删不掉的孤儿进程。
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
    return session.client.callTool({ name: tool.originalName, arguments: args ?? {} }, undefined, { timeout: CALL_TIMEOUT_MS });
  }

  /// 所有已连接服务器的工具汇总，带上前缀。没连上的跳过——
  /// 一个连不上的 MCP 不该让整轮对话没有工具可用。
  tools() {
    const rows = [];
    for (const session of this.sessions.values()) rows.push(...session.tools);
    return rows;
  }

  async closeAll() {
    for (const id of [...this.sessions.keys()]) await this.disconnect(id);
  }
}

/// 把底层错误翻成一句人能读懂的话，并保留错误码供排查。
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
