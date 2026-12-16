import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpServers } from '../mcp-servers.mjs';
import { AbilityCenter } from '../channels/ability-center.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';

// Installing MCP in chat and settings must write the same config and switches;
// the key safety valve: local commands must not start on their own.

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pupu-mcptools-'));
  const store = { abilities: new AbilityCenter(root), config: null, memories: [] };
  await store.abilities.init();
  const engine = new PiEngine(store);
  engine.mcp = new McpServers(root);
  await engine.mcp.init();
  return { engine, store, root };
}

const byName = (tools, name) => tools.find(tool => tool.name === name);

test('a remote MCP can be installed straight from a conversation', async () => {
  const { engine, store } = await fixture();
  const tools = engine.mcpTools();
  const result = await byName(tools, 'mcp_install').execute('1', {
    id: 'demo', title: 'Demo', url: 'http://127.0.0.1:9/mcp',
  });
  assert.ok(result);
  assert.equal(engine.mcp.list().length, 1, 'config written');
  // Immediately visible in the ability centre, switchable
  const listed = store.abilities.list({ external: engine.mcp.list().map(item => ({ ...item, id: `mcp:${item.id}`, serverId: item.id })) });
  const row = listed.items.find(item => item.id === 'mcp:demo');
  assert.ok(row, 'external ability appears in the ability center');
  assert.equal(row.removable, true, 'user-installed entries are removable');
  assert.equal(row.enabled, false, 'a freshly installed MCP must start switched off');
});

test('a local command is refused until the user confirms', async () => {
  const { engine } = await fixture();
  const install = byName(engine.mcpTools(), 'mcp_install');
  const first = await install.execute('1', { id: 'local', command: 'npx', args: ['-y', 'some-mcp'] });
  assert.equal(engine.mcp.list().length, 0, 'nothing installed without confirmation');
  assert.match(JSON.stringify(first), /needsConfirmation/);
  assert.match(JSON.stringify(first), /npx/, 'the exact command is surfaced');

  await install.execute('2', { id: 'local', command: 'npx', args: ['-y', 'some-mcp'], confirmed: true });
  assert.equal(engine.mcp.list().length, 1, 'installs after explicit confirmation');
});

test('removing from a conversation clears it from the ability center too', async () => {
  const { engine, store } = await fixture();
  await byName(engine.mcpTools(), 'mcp_install').execute('1', { id: 'gone', url: 'http://127.0.0.1:9/mcp' });
  await byName(engine.mcpTools(), 'mcp_remove').execute('2', { id: 'gone' });
  const listed = store.abilities.list({ external: engine.mcp.list().map(item => ({ ...item, id: `mcp:${item.id}`, serverId: item.id })) });
  assert.equal(listed.items.some(item => item.id === 'mcp:gone'), false);
});

test('the management tools do not collide with external mcp__ tools', async () => {
  const { engine, store } = await fixture();
  const management = engine.mcpTools().map(tool => tool.name);
  for (const name of management) {
    // An external tool looks like this and must not be eaten by MCP management.
    const external = { name: `mcp__demo__${name}` };
    const hit = store.abilities.abilityFor(external);
    assert.notEqual(hit?.id, 'mcp', `${name} must not claim external tools`);
  }
});
