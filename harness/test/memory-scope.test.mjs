import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../store.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';

async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-memory-scope-'));
  const stores = [];
  t.after(async () => { for (const store of stores) store.memory?.close(); await rm(root, { recursive: true, force: true }); });
  return { root, async open() { const store = new AppStore(root); stores.push(store); await store.init(); return store; } };
}

const fakeHistory = items => ({ inventory: async () => ({ items }) });
const toolNamed = (tools, name) => tools.find(tool => tool.name === name);
const payloadOf = result => JSON.parse(result.content[0].text);
const silentManager = { getBranch: () => [] };

test('a project memory follows its session id, not the project name', async t => {
  const areaOf = await area(t), store = await areaOf.open();
  await store.remember('构建用 pnpm', { scope: '看板', project: 's-board' });
  // Sentence doesn't name the project and the project was renamed: id still recalls it.
  const hit = store.recallMemories('这个构建怎么跑', { scope: '工位', project: 's-board' });
  assert.ok(hit.some(entry => entry.text === '构建用 pnpm'));
  const miss = store.recallMemories('这个构建怎么跑', { scope: '打水漂', project: 's-game' });
  assert.ok(!miss.some(entry => entry.text === '构建用 pnpm'));
});

test('two projects sharing a name never borrow each other facts', async t => {
  const areaOf = await area(t), store = await areaOf.open();
  await store.remember('主色是蓝色', { scope: '小游戏', project: 's-one' });
  await store.remember('主色是绿色', { scope: '小游戏', project: 's-two' });
  const one = store.recallMemories('主色', { scope: '小游戏', project: 's-one' }).map(entry => entry.text);
  const two = store.recallMemories('主色', { scope: '小游戏', project: 's-two' }).map(entry => entry.text);
  assert.deepEqual(one, ['主色是蓝色']);
  assert.deepEqual(two, ['主色是绿色']);
});

test('a legacy project fact is claimed by the next write instead of duplicated', async t => {
  const areaOf = await area(t), store = await areaOf.open();
  await store.remember('用 pnpm', { scope: '看板' });
  await store.remember('用 pnpm', { scope: '看板', project: 's-board' });
  const rows = store.memories.filter(entry => entry.text === '用 pnpm');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].project, 's-board');
});

test('the engine reads the project from the session index, not from a name guess', async () => {
  const engine = new PiEngine({ root: '/tmp' });
  engine.history = fakeHistory([
    { id: 's-board', kind: 'project', title: '看板', project: { root: '/Volumes/x/proj' } },
    { id: 's-chat', kind: 'chat', title: '闲聊' },
  ]);
  assert.deepEqual(await engine._projectScope('s-board'), { id: 's-board', title: '看板', root: '/Volumes/x/proj' });
  assert.equal(await engine._projectScope('s-chat'), null);
  assert.equal(await engine._projectScope('missing'), null);
  assert.equal((await engine._resolveProject('看板')).id, 's-board');
  assert.equal(await engine._resolveProject('没有这个项目'), null);
});

test('remember_fact refuses a scope that is not a real project and defaults to the current one', async t => {
  const areaOf = await area(t), store = await areaOf.open();
  const engine = new PiEngine(store);
  engine.history = fakeHistory([{ id: 's-board', kind: 'project', title: '看板', project: { root: '/x' } }]);
  const global = toolNamed(engine.memoryTools({ manager: silentManager }), 'remember_fact');
  await assert.rejects(() => global.execute('id', { fact: '构建用 pnpm', scope: '看板项目' }), /没有找到叫「看板项目」的项目/);
  const scoped = payloadOf(await global.execute('id', { fact: '构建用 pnpm', scope: '看板' }));
  assert.equal(scoped.scope, '看板');
  assert.equal(scoped.project, 's-board');

  // Project sessions don't write scope: defaults to current project, not global.
  const inProject = toolNamed(engine.memoryTools({ manager: silentManager, memoryProject: { id: 's-board', title: '看板' } }), 'remember_fact');
  const auto = payloadOf(await inProject.execute('id', { fact: '发布走 TestFlight' }));
  assert.equal(auto.project, 's-board');
  assert.equal(auto.scope, '看板');
});

test('an existing v1 database gains the project column in place', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-memory-upgrade-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(root, 'memory.sqlite'));
  db.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE facts(id TEXT PRIMARY KEY,text TEXT NOT NULL,kind TEXT NOT NULL,scope TEXT NOT NULL,
      pinned INTEGER NOT NULL,created_at TEXT,updated_at TEXT,superseded_by TEXT,family TEXT NOT NULL,revision INTEGER NOT NULL,
      source_json TEXT);
    CREATE VIRTUAL TABLE facts_fts USING fts5(id UNINDEXED,terms);
    CREATE TABLE audit(id INTEGER PRIMARY KEY, fact_id TEXT NOT NULL, action TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE direct_sources(id TEXT PRIMARY KEY,text TEXT NOT NULL);
    INSERT INTO meta VALUES('schema','1');`);
  db.prepare('INSERT INTO facts(id,text,kind,scope,pinned,created_at,updated_at,superseded_by,family,revision,source_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run('old', '旧的一条', 'preference', 'global', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', null, 'old', 1, null);
  db.close();

  const first = new AppStore(root); await first.init();
  assert.equal(first.memories.length, 1);
  assert.equal(first.memories[0].project, null);
  first.memory.close();

  // Open again: migration must not repeat or lose old records.
  const again = new AppStore(root); await again.init();
  t.after(() => again.memory.close());
  assert.equal(again.memories[0].text, '旧的一条');
});
