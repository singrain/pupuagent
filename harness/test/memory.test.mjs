import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../store.mjs';
import { memoryLimits } from '../store/memory.mjs';
import { SessionManager } from '@earendil-works/pi-coding-agent';
async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-memory-v1-'));
  const stores = [];
  t.after(async () => { for (const s of stores) s.memory?.close(); await rm(root, { recursive: true, force: true }); });
  return { root, async open() { const store = new AppStore(root); stores.push(store); await store.init(); return store; } };
}
test('legacy migration preserves identity and unknown provenance; no stale backup resurrection', async t => {
  const a = await area(t);
  const legacy = [{ id: 'stable', text: '喜欢简短', createdAt: '2026-01-01T00:00:00Z' }, '旧格式'];
  await writeFile(join(a.root, 'memory.json'), JSON.stringify(legacy));
  await writeFile(join(a.root, 'memory.json.bak'), JSON.stringify(legacy));
  const store = await a.open();
  assert.equal(store.memories[0].id, 'stable'); assert.equal(store.memories[0].source, null);
  assert.equal(store.memories[0].createdAt, legacy[0].createdAt);
  assert.ok(!(await readdir(a.root)).some(n => n.startsWith('memory.json')));
  await store.forget('stable');
  // A stale old-version file after a committed migration must never re-import.
  await writeFile(join(a.root, 'memory.json'), JSON.stringify(legacy));
  const again = await a.open(); assert.equal(again.memories.length, 1); assert.equal(again.memories[0].text, '旧格式');
});
test('bad legacy data is preserved and never partially imported', async t => {
  const a = await area(t), file = join(a.root, 'memory.json'), raw = '[{"text":"good"},{"bad":true}]';
  await writeFile(file, raw); await assert.rejects(a.open(), /MEMORY_DAMAGED/);
  assert.equal(await readFile(file, 'utf8'), raw);
  await writeFile(file, '[{"id":"valid","text":"good"}]');
  const store = await a.open(); assert.deepEqual(store.memories.map(m => m.id), ['valid']);
});
test('concurrent stores serialize committed writes, revisions reject lost updates', async t => {
  const a = await area(t), one = await a.open(), two = await a.open();
  await Promise.all(Array.from({ length: 50 }, (_, n) => (n % 2 ? one : two).remember(`并发记忆${n}`)));
  assert.equal(one.memories.length, 50); assert.equal(two.memories.length, 50);
  const first = one.memories[0];
  const { entry } = await one.updateMemory(first.id, '已更新', { revision: first.revision });
  await assert.rejects(two.updateMemory(first.id, '覆盖', { revision: first.revision }), /没有找到/);
  await assert.rejects(two.forget(entry.id, { revision: first.revision }), /已更新/);
});
test('update supersedes active fact; forget purges whole family, source text and FTS', async t => {
  const a = await area(t), store = await a.open();
  const old = await store.remember('住在深圳', { source: { type: 'direct', text: '记住我住在深圳' } });
  const { entry } = await store.updateMemory(old.id, '住在杭州', { source: { type: 'direct', text: '请把深圳改为杭州' } });
  assert.deepEqual(store.memories.map(e => e.text), ['住在杭州']);
  assert.equal(store.memory.get(old.id).supersededBy, entry.id);
  assert.equal(store.searchMemories('深圳').length, 0);
  assert.equal((await store.memorySource(entry.id)).text, '请把深圳改为杭州');
  await store.forget(entry.id);
  assert.equal(store.memory.list({ all: true }).length, 0);
  assert.equal(store.memory.db.prepare('SELECT count(*) n FROM direct_sources').get().n, 0);
  assert.equal(store.memory.db.prepare('SELECT count(*) n FROM facts_fts').get().n, 0);
  assert.equal((await a.open()).memories.length, 0);
  assert.equal(store.memory.db.prepare("SELECT count(*) n FROM audit WHERE action='forget'").get().n, 1);
});
test('Chinese short words, aliases, literal FTS syntax and project boundaries', async t => {
  const a = await area(t), s = await a.open();
  await s.remember('广东的配色是蓝色', { kind: 'project', scope: 'Pupu' });
  await s.remember('另一个项目只能发 develop', { kind: 'project', scope: 'Other' });
  await s.remember('噗噗是我的伙伴', { kind: 'event' });
  assert.equal(s.searchMemories('广东').length, 1);
  assert.equal(s.searchMemories('蓝').length, 1);
  assert.ok(s.searchMemories('pupu').some(e => e.text.includes('伙伴')));
  assert.doesNotThrow(() => s.searchMemories('" OR *: -(bad)'));
  assert.deepEqual(s.recallMemories('请修改广东配色'), []);
  assert.ok(s.recallMemories('Pupu 广东配色').some(e => e.text.includes('广东')));
  assert.ok(s.recallMemories('噗噗 广东配色').some(e => e.text.includes('广东')));
  assert.ok(!s.recallMemories('Pupu 广东配色').some(e => e.scope === 'Other'));
});
test('recall is bounded, whole-fact and refreshes after edit/delete', async t => {
  const a = await area(t), s = await a.open();
  for (let n = 0; n < 40; n++) await s.remember(`回答偏好${n}：${'详细说明'.repeat(80)}`, { pinned: n < 3 });
  const recalled = s.recallMemories('回答偏好');
  assert.ok(recalled.length <= memoryLimits.entries);
  assert.ok(recalled.reduce((n, e) => n + JSON.stringify(e).length, 0) <= memoryLimits.characters);
  assert.ok(recalled.every(e => s.memory.get(e.id).text === e.text));
  const target = recalled[0]; await s.forget(target.id);
  assert.ok(!s.recallMemories('回答偏好').some(e => e.id === target.id));
});
test('source lookup resolves original entry after compaction and branch change', async t => {
  const a = await area(t), s = await a.open();
  const manager = SessionManager.create(a.root, join(a.root, 'sessions'));
  const first = manager.appendMessage({ role: 'user', content: '记住：Pupu项目只推main', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: '记住啦' }], api: 'openai-completions', provider: 'fixture', model: 'fixture', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: Date.now() });
  manager.appendCompaction('summary only', first, 10000);
  const entry = await s.remember('Pupu项目只推main', { source: { type: 'session', sessionId: manager.getSessionId(), messageId: first } });
  const original = await s.memorySource(entry.id);
  assert.equal(original.available, true); assert.equal(original.text, '记住：Pupu项目只推main');
  const legacy = await s.remember('无来源'); assert.equal((await s.memorySource(legacy.id)).available, false);
});
test('PI memory tools use accepted user messages, never a synthetic continuation as provenance', async t => {
  const { PiEngine } = await import('../agent/pi-engine.mjs');
  const a = await area(t), store = await a.open(), engine = new PiEngine(store);
  const manager = SessionManager.create(a.root, join(a.root, 'sessions'));
  const original = manager.appendMessage({ role: 'user', content: '记住我喜欢绿色', timestamp: Date.now() });
  manager.appendMessage({ role: 'user', content: '宿主内部：继续剩余工作', timestamp: Date.now() });
  const tools = engine.memoryTools({ manager, userMessages: new Set(['记住我喜欢绿色']) });
  await tools.find(t => t.name === 'remember_fact').execute('fixture', { fact: '喜欢绿色' });
  assert.equal(store.memories[0].source.messageId, original);
  const source = tools.find(t => t.name === 'read_memory');
  const response = JSON.parse((await source.execute('fixture', { id: store.memories[0].id })).content[0].text);
  // SessionManager may not yet flush an all-user fixture; the ID remains host-owned.
  assert.equal(response.entry.source.messageId, original);
  const matches = JSON.parse((await tools.find(t => t.name === 'search_memory').execute('fixture', { query: '绿色' })).content[0].text);
  assert.equal(matches[0].id, store.memories[0].id);
});
test('secure forget removes deleted fact and direct-source text from the owned SQLite file', async t => {
  const a = await area(t), s = await a.open();
  const unique = 'PUBLIC_FORGET_FIXTURE_NEVER_A_REAL_SECRET';
  const first = await s.remember(unique, { source: { type: 'direct', text: `Remember ${unique}` } });
  const { entry } = await s.updateMemory(first.id, unique + '_NEXT', { source: { type: 'direct', text: unique + '_SOURCE' } });
  await s.forget(entry.id);
  assert.ok(!(await readFile(join(a.root, 'memory.sqlite'))).includes(Buffer.from(unique)));
});
test('explicit reconfirmation attaches a real source to a legacy fact without duplicating it', async t => {
  const a = await area(t); await writeFile(join(a.root, 'memory.json'), '[{"id":"legacy","text":"喜欢简短"}]');
  const s = await a.open();
  const entry = await s.remember('喜欢简短', { source: { type: 'direct', text: '请记住我喜欢简短' } });
  assert.equal(s.memories.length, 1); assert.equal(entry.id, 'legacy');
  assert.equal((await s.memorySource(entry.id)).text, '请记住我喜欢简短');
});
test('review regression: old and pinned preferences cannot starve relevant/new/project memories', async t => {
  const a = await area(t), s = await a.open();
  for (let n = 0; n < 15; n++) await s.remember(`偏好条目${n}：喜欢方案${n}`);
  const latest = await s.remember('新偏好：喜欢橙色');
  const project = await s.remember('Pupu项目使用星空配色', { kind: 'project', scope: 'Pupu' });
  let recalled = s.recallMemories('Pupu项目星空配色和橙色偏好');
  assert.ok(recalled.some(e => e.id === latest.id)); assert.ok(recalled.some(e => e.id === project.id));
  for (const e of s.memories.slice(0, 4)) s.memory.pin(e.id, true, e.revision);
  recalled = s.recallMemories('Pupu项目星空配色和橙色偏好');
  assert.ok(recalled.some(e => e.id === latest.id)); assert.ok(recalled.some(e => e.id === project.id));
  assert.ok(recalled.length <= 12);
  const recentCore = s.recallMemories('完全无关话题');
  assert.ok(recentCore.length <= memoryLimits.coreEntries);
});
test('review regression: project cues, word boundaries, explicit scopes and regex metacharacters', async t => {
  const a = await area(t), s = await a.open();
  const web = await s.remember('使用pnpm构建', { kind: 'project', scope: 'web' });
  const special = await s.remember('使用特殊部署', { kind: 'project', scope: 'demo+[x]' });
  assert.ok(!s.recallMemories('我今天在web上看到一个视频，介绍pnpm构建').some(e => e.id === web.id));
  assert.ok(!s.recallMemories('webcam项目怎么构建').some(e => e.id === web.id));
  assert.ok(s.recallMemories('web项目使用什么构建').some(e => e.id === web.id));
  assert.ok(s.recallMemories('项目「web」怎么构建').some(e => e.id === web.id));
  assert.ok(s.recallMemories('pnpm构建', { scope: 'web' }).some(e => e.id === web.id));
  assert.ok(s.recallMemories('demo+[x]项目特殊部署').some(e => e.id === special.id));
});
test('review regression: empty search is newest-first, matching ignores Latin case, unchanged saves are no-ops', async t => {
  const a = await area(t), s = await a.open();
  const first = await s.remember('Prefers TypeScript');
  const second = await s.remember('第二条');
  assert.deepEqual(s.searchMemories('').map(e => e.id), [second.id, first.id]);
  assert.equal(s.requireOneMemory('prefers typescript').id, first.id);
  const revision = first.revision;
  const result = await s.updateMemory(first.id, first.text, { revision });
  assert.equal(result.entry.id, first.id); assert.equal(result.entry.revision, revision);
  assert.equal(s.memory.list({ all: true }).length, 2);
});
test('review regression: scheduled execution can recall but never write a fake user memory', async t => {
  const { PiEngine } = await import('../agent/pi-engine.mjs');
  const a = await area(t), s = await a.open(), engine = new PiEngine(s);
  const names = engine.collectTools({}, { options: { taskId: 'fixture' } }).map(t => t.name);
  assert.ok(names.includes('search_memory')); assert.ok(names.includes('read_memory'));
  assert.ok(!names.includes('remember_fact')); assert.ok(!names.includes('edit_memory'));
});
test('review regression: successful persistence is distinct from current recall selection', async t => {
  const { PiEngine } = await import('../agent/pi-engine.mjs');
  const a = await area(t), s = await a.open(), engine = new PiEngine(s);
  for (let n = 0; n < 4; n++) await s.remember(`固定资料${n}`, { pinned: true });
  const tool = engine.memoryTools({ userMessages: new Set(['请记住这个要求']) }).find(t => t.name === 'remember_fact');
  const response = JSON.parse((await tool.execute('fixture', { fact: '喜欢冬季清晨散步' })).content[0].text);
  assert.equal(response.stored, true); assert.equal(response.recall.selectedForCurrentQuery, false);
  assert.equal(s.searchMemories('散步')[0].id, response.id);
});
test('R2: explicit language/name profile survives newer preferences, restart, update and opt-out', async t => {
  const a = await area(t), s = await a.open();
  const base = await s.remember('回答一律用中文，称呼我示例用户');
  assert.equal(base.kind, 'profile'); assert.equal(base.pinned, true);
  for (let n = 0; n < 20; n++) await s.remember(`普通喜好${n}：${n}号配色`);
  assert.ok(s.recallMemories('帮我写个排序函数').some(e => e.id === base.id));
  const restored = await a.open();
  assert.ok(restored.recallMemories('解释网络协议').some(e => e.id === base.id));
  const { entry } = await restored.updateMemory(base.id, '回答一律用英文，称呼我小明', { revision: base.revision });
  assert.ok(restored.recallMemories('帮我写个排序函数').some(e => e.id === entry.id));
  assert.ok(!restored.recallMemories('帮我写个排序函数').some(e => e.id === base.id));
  restored.memory.pin(entry.id, false, entry.revision);
  const again = await a.open();
  assert.equal(again.memory.get(entry.id).pinned, false, 'explicit opt-out survives policy initialization');
  assert.ok(!again.recallMemories('排序函数').some(e => e.id === entry.id));
});
test('R2: all fixed entries are injected, fifth pin/new pinned write rejects atomically, freeing a slot works', async t => {
  const a = await area(t), s = await a.open();
  const entries = [];
  for (let n = 0; n < 4; n++) entries.push(await s.remember(`固定内容${n}`, { pinned: true }));
  const ordinary = await s.remember('待常驻内容');
  assert.deepEqual(new Set(s.recallMemories('其他话题').map(e => e.id)), new Set(entries.map(e => e.id)));
  await assert.rejects(async () => s.memory.pin(ordinary.id, true, ordinary.revision), /最多常驻 4 条/);
  const original = s.memories;
  await assert.rejects(s.remember('Call me FutureName', { source: { type: 'direct', text: 'Please call me FutureName' } }), /最多常驻 4 条/);
  assert.deepEqual(s.memories, original);
  assert.equal(s.memory.db.prepare('SELECT count(*) n FROM direct_sources').get().n, 0, 'rejected write leaves no source fragment');
  s.memory.pin(entries[0].id, false, entries[0].revision);
  const accepted = s.memory.pin(ordinary.id, true, ordinary.revision);
  assert.ok(s.recallMemories('其他话题').some(e => e.id === accepted.id));
});
test('R2: pin length overflow and pinned edit overflow preserve the old state', async t => {
  const a = await area(t), s = await a.open();
  const first = await s.remember('常驻甲'.repeat(140), { pinned: true });
  await s.remember('常驻乙'.repeat(140), { pinned: true });
  await s.remember('常驻丙'.repeat(140), { pinned: true });
  const last = await s.remember('末条');
  s.memory.pin(last.id, true, last.revision);
  const old = s.memory.get(last.id);
  await assert.rejects(s.updateMemory(last.id, '增长'.repeat(240), { revision: old.revision }), /长度预算/);
  assert.deepEqual(s.memory.get(last.id), old);
  assert.equal(s.memory.list({ all: true }).length, 4);
  assert.ok(s.recallMemories('其他话题').some(e => e.id === first.id));
});
test('R2: legacy basic profiles migrate once and old over-limit pins are retained with explicit notice', async t => {
  const a = await area(t);
  await writeFile(join(a.root, 'memory.json'), JSON.stringify([{ id: 'name', text: '叫我小明' }, { id: 'language', text: 'Always reply in English' }, { id: 'ordinary', text: '项目函数叫我帮忙' }]));
  const s = await a.open();
  assert.equal(s.memory.get('name').pinned, true); assert.equal(s.memory.get('language').pinned, true);
  assert.equal(s.memory.get('ordinary').kind, 'preference');
  for (let n = 0; n < 4; n++) await s.remember(`历史额外固定${n}`);
  // Simulate the previous unreleased implementation, which admitted arbitrary pins.
  s.memory.db.exec("UPDATE facts SET pinned=1; DELETE FROM meta WHERE key='profile_policy';");
  const migrated = await a.open();
  assert.equal(migrated.memories.length, 7);
  assert.equal(migrated.memories.filter(e => e.pinned).length, 4);
  assert.ok(migrated.memoryWarnings[0].includes('内容没有删除'));
  assert.ok(migrated.memory.get('name').pinned); assert.ok(migrated.memory.get('language').pinned);
  assert.equal((await a.open()).memories.filter(e => e.pinned).length, 4);
});
test('R2: model tools can explicitly set/cancel fixed memory and never report failed pin as success', async t => {
  const { PiEngine } = await import('../agent/pi-engine.mjs');
  const a = await area(t), s = await a.open(), engine = new PiEngine(s);
  const tools = engine.memoryTools();
  const saved = JSON.parse((await tools.find(t => t.name === 'remember_fact').execute('fixture', { fact: 'Reply in Japanese', kind: 'profile' })).content[0].text);
  assert.equal(saved.pinned, true); assert.match(saved.note, /每轮注入/);
  const edit = tools.find(t => t.name === 'edit_memory');
  const result = JSON.parse((await edit.execute('fixture', { action: 'pin', match: saved.id, pinned: false, revision: saved.revision })).content[0].text);
  assert.equal(result.entry.pinned, false);
  await assert.rejects(edit.execute('fixture', { action: 'pin', match: saved.id }), /明确/);
});
test('R2: upgrading an old explicit unpin does not silently restore the name to fixed memory', async t => {
  const a = await area(t), s = await a.open();
  const first = await s.remember('Call me DemoName');
  s.memory.pin(first.id, false, first.revision);
  s.memory.db.exec("UPDATE facts SET kind='preference'; DELETE FROM meta WHERE key='profile_policy';");
  const next = await a.open();
  assert.equal(next.memory.get(first.id).kind, 'profile');
  assert.equal(next.memory.get(first.id).pinned, false);
  assert.deepEqual(next.memoryWarnings, []);
});
test('R2: basic classification does not turn project names or English timing instructions into personal profiles', async t => {
  const a = await area(t), s = await a.open();
  assert.equal((await s.remember('项目函数叫我帮忙')).kind, 'preference');
  assert.equal((await s.remember('Respond in time to a network event')).pinned, false);
  assert.equal((await s.remember('我叫小明')).pinned, true);
  assert.equal((await s.remember('回答语言是日语')).pinned, true);
});
test('R3: profile classification requires complete name/language clauses, not incidental words or tasks', async t => {
  const { isCorePreference } = await import('../store/memory.mjs');
  for (const text of ['用户叫我去看日志', '用户叫 我去看日志', '用户叫小明去看日志', '用户叫服务启动', '帮我把回答用中文写出来', '喜欢深色模式', '称呼0', '项目里叫我改配色', '回答用英文缩写', 'Call me when finished', '叫我去查日志', '叫我小明；这次帮我改代码']) {
    assert.equal(isCorePreference(text), false, text);
  }
  for (const text of ['回答一律用中文，称呼我示例用户', '用户叫小明', '用户称呼：小明', '回复语言：中文', '我叫小明', 'My name is DemoName', 'Always reply in English', 'Reply in Japanese', '请用日语回答']) {
    assert.equal(isCorePreference(text), true, text);
  }
});
test('R3: invalid explicit profile labels reject without filling slots or leaving source/audit/FTS fragments', async t => {
  const a = await area(t), s = await a.open();
  const before = ['facts', 'facts_fts', 'direct_sources', 'audit'].map(table => s.memory.db.prepare(`SELECT count(*) n FROM ${table}`).get().n);
  for (const text of ['喜欢深色模式', '称呼0', '称呼1', '称呼2']) {
    await assert.rejects(s.remember(text, { kind: 'profile', source: { type: 'direct', text: `记住${text}` } }), /无法确认/);
  }
  assert.deepEqual(['facts', 'facts_fts', 'direct_sources', 'audit'].map(table => s.memory.db.prepare(`SELECT count(*) n FROM ${table}`).get().n), before);
  const actual = await s.remember('叫我示例用户', { kind: 'profile' });
  assert.equal(actual.pinned, true);
  assert.ok(s.recallMemories('讲个笑话').some(e => e.id === actual.id));
  const ordinary = await s.remember('喜欢深色模式');
  assert.equal(ordinary.kind, 'preference'); assert.equal(ordinary.pinned, false);
  const old = s.memories;
  await assert.rejects(async () => s.memory.update(ordinary.id, '用户叫我去看日志', { kind: 'profile' }), /无法确认/);
  assert.deepEqual(s.memories, old);
});
