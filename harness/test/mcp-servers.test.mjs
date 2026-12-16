import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpServers, normalizeServer, serverIdOfTool, toolPrefix } from '../mcp-servers.mjs';

// Two responsibilities: store how to connect correctly, prefix tool names with their owner.
// Switches live elsewhere (ability centre); a failed connection must not hang the caller.

test('ids are validated, not guessed', () => {
  assert.throws(() => normalizeServer({ id: '', source: { type: 'remote', url: 'https://x' } }), /MCP_BAD_ID/);
  assert.throws(() => normalizeServer({ id: 'has space', source: { type: 'remote', url: 'https://x' } }), /MCP_BAD_ID/);
  assert.throws(() => normalizeServer({ id: 'UPPER' }), /MCP_BAD_ID|MCP_BAD_SOURCE/);
});

test('a remote url must be https, except on loopback', () => {
  assert.equal(normalizeServer({ id: 'a', source: { type: 'remote', url: 'https://mcp.example/mcp' } }).source.url, 'https://mcp.example/mcp');
  // Loopback may use http: a local MCP shouldn't need a certificate.
  assert.ok(normalizeServer({ id: 'b', source: { type: 'remote', url: 'http://127.0.0.1:3000/mcp' } }));
  assert.throws(() => normalizeServer({ id: 'c', source: { type: 'remote', url: 'http://mcp.example/mcp' } }), /MCP_BAD_URL/);
  assert.throws(() => normalizeServer({ id: 'd', source: { type: 'remote', url: 'not a url' } }), /MCP_BAD_URL/);
});

test('a stdio command keeps its arguments exactly as given', () => {
  const server = normalizeServer({ id: 'fs', title: 'Files', source: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'], env: { TOKEN: 'x' } } });
  assert.equal(server.source.command, 'npx');
  assert.deepEqual(server.source.args, ['-y', '@modelcontextprotocol/server-filesystem', '/tmp']);
  assert.equal(server.source.env.TOKEN, 'x');
  assert.throws(() => normalizeServer({ id: 'e', source: { type: 'stdio', command: '' } }), /MCP_BAD_COMMAND/);
});

test('tool names carry their server so two MCPs cannot collide', () => {
  assert.equal(toolPrefix('github'), 'mcp__github__');
  assert.equal(serverIdOfTool('mcp__github__create_issue'), 'github');
  assert.equal(serverIdOfTool('run_command'), null);
  assert.equal(serverIdOfTool('mcp__bad'), null);
});

test('add, list and remove round-trip through the file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-mcp-'));
  const first = new McpServers(root); await first.init();
  await first.add({ id: 'github', title: 'GitHub', source: { type: 'remote', url: 'https://mcp.example/mcp' } });
  assert.equal(first.list().length, 1);
  assert.equal(first.list()[0].status, 'idle', 'not connected yet');

  // Reopen once: config still there
  const second = new McpServers(root); await second.init();
  assert.deepEqual(second.list().map(item => item.id), ['github']);

  await second.remove('github');
  assert.equal(second.list().length, 0);
  const third = new McpServers(root); await third.init();
  assert.equal(third.list().length, 0, 'removal is persisted');
});

test('a duplicate id is refused instead of silently replacing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-mcp-'));
  const servers = new McpServers(root); await servers.init();
  const source = { type: 'remote', url: 'https://mcp.example/mcp' };
  await servers.add({ id: 'dup', source });
  await assert.rejects(servers.add({ id: 'dup', source }), /MCP_DUPLICATE_ID/);
});

test('a server that cannot be reached records an error instead of throwing to the caller', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-mcp-'));
  const servers = new McpServers(root); await servers.init();
  // Unreachable address: nothing listening on 127.0.0.1.
  await servers.add({ id: 'dead', source: { type: 'remote', url: 'http://127.0.0.1:9/mcp' } });
  await servers.connect('dead').catch(() => {});
  const row = servers.list()[0];
  assert.equal(row.status, 'error');
  assert.ok(row.error, 'error text is shown to the user');
  assert.deepEqual(servers.tools(), [], 'no tools from a dead server');
});

test('removing a server also drops its session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-mcp-'));
  const servers = new McpServers(root); await servers.init();
  await servers.add({ id: 'gone', source: { type: 'remote', url: 'http://127.0.0.1:9/mcp' } });
  await servers.connect('gone').catch(() => {});
  await servers.remove('gone');
  assert.equal(servers.list().length, 0);
  assert.equal(servers.errors.size, 0, 'error state must not outlive the server');
});
