import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeServer, searchRegistry, MIN_QUERY } from '../mcp-registry.mjs';

// The registry gives metadata only. This layer turns its shape into how to connect
// and fails cleanly — never an empty list implying none exist.

const json = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => payload });

test('a remote entry becomes a remote source', () => {
  const entry = describeServer({ server: {
    name: 'io.github.acme/weather', title: 'Weather', description: 'Forecasts', version: '1.2.0',
    remotes: [{ type: 'streamable-http', url: 'https://mcp.acme.dev/mcp' }],
  } });
  assert.equal(entry.kind, 'remote');
  assert.deepEqual(entry.source, { type: 'remote', url: 'https://mcp.acme.dev/mcp' });
  assert.equal(entry.suggestedId, 'weather');
  assert.equal(entry.title, 'Weather');
});

test('a package-only entry becomes an npx command', () => {
  const entry = describeServer({ server: {
    name: 'io.github.acme/files', description: 'Files', version: '0.1.0',
    packages: [{ registryType: 'npm', identifier: '@acme/files-mcp', packageArguments: [{ value: '/tmp' }] }],
  } });
  assert.equal(entry.kind, 'stdio');
  assert.equal(entry.source.command, 'npx');
  assert.deepEqual(entry.source.args, ['-y', '@acme/files-mcp', '/tmp']);
});

test('an entry with neither remotes nor packages has no source', () => {
  const entry = describeServer({ server: { name: 'io.github.acme/empty', description: 'x' } });
  assert.equal(entry.source, null);
  assert.equal(entry.kind, null);
});

test('a missing title falls back to the name tail instead of showing null', () => {
  const entry = describeServer({ server: { name: 'io.github.acme/thing', description: 'x', remotes: [{ url: 'https://a.dev/mcp' }] } });
  assert.equal(entry.title, 'thing');
});

test('duplicate urls under different namespaces collapse into one row', async () => {
  const payload = { servers: [
    { server: { name: 'a.one/github', description: 'x', remotes: [{ url: 'https://same.dev/mcp' }] } },
    { server: { name: 'b.two/github', description: 'x', remotes: [{ url: 'https://same.dev/mcp' }] } },
  ] };
  const items = await searchRegistry('github', { fetchImpl: async () => json(payload) });
  assert.equal(items.length, 1, 'same endpoint should not appear twice');
});

test('a too-short query is refused before any request', async () => {
  let called = false;
  await assert.rejects(
    searchRegistry('ab', { fetchImpl: async () => { called = true; return json({ servers: [] }); } }),
    /REGISTRY_QUERY_TOO_SHORT/,
  );
  assert.equal(called, false);
  assert.equal(MIN_QUERY, 3);
});

test('a network failure is an error, not an empty result', async () => {
  await assert.rejects(
    searchRegistry('github', { fetchImpl: async () => { throw new Error('boom'); } }),
    /REGISTRY_UNREACHABLE/,
  );
});

test('a non-200 is reported with its status', async () => {
  await assert.rejects(
    searchRegistry('github', { fetchImpl: async () => json({}, 503) }),
    /REGISTRY_HTTP_503/,
  );
});
