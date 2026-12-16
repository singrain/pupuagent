import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore, readJson, writeJson } from '../store.mjs';
import { FileAccess } from '../store/files.mjs';
import { Scheduler, TASK_HISTORY_LIMIT, EVENT_HISTORY_LIMIT } from '../scheduler/scheduler.mjs';
import { NetworkAccess, hourlyWindow } from '../tool/network.mjs';
import { customModelLimits } from '../model-limits.mjs';
import { stripStaleCapabilityClaims } from '../agent/pi-engine.mjs';

async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-hardening-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'app'), files = join(root, 'files');
  await mkdir(app); await mkdir(files);
  return { root, app, files };
}

test('memories gain ids, can be corrected, and only real credential shapes are refused', async t => {
  const { app } = await area(t);
  const store = new AppStore(app); await store.init();
  const first = await store.remember('示例用户喜欢简洁回答');
  assert.ok(first.id, 'a saved memory must carry a stable id');
  // A preference that merely mentions the word "token" is still a preference.
  assert.ok((await store.remember('用户说 token 这个词别过度解释')).id);
  await assert.rejects(store.remember('sk-abcdefghijklmnopqrstuvwx'), /密钥/);
  await assert.rejects(store.remember('密码是 hello123'), /密钥/);
  const { entry, before } = await store.updateMemory('简洁回答', '示例用户喜欢先给结论再说细节');
  assert.equal(before, '示例用户喜欢简洁回答');
  assert.equal(entry.text, '示例用户喜欢先给结论再说细节');
  assert.equal((await store.forget('token')).text, '用户说 token 这个词别过度解释');
  assert.equal(store.memories.length, 1);
  await assert.rejects(store.forget('根本没有这一条'), /没有找到/);
});

test('an ambiguous forget lists candidates instead of removing several memories', async t => {
  const { app } = await area(t);
  // Legacy entries were plain text without ids.
  await writeJson(join(app, 'memory.json'), ['旧格式记忆一：喜欢简洁', '旧格式记忆二：喜欢简洁']);
  const store = new AppStore(app); await store.init();
  assert.equal(store.memories.length, 2);
  assert.ok(store.memories.every(memory => memory.id), 'legacy memories must be migrated to id form');
  await assert.rejects(store.forget('喜欢简洁'), /匹配到 2 条/);
  assert.equal(store.memories.length, 2, 'an ambiguous forget must not delete anything');
  assert.equal((await store.forget(store.memories[0].id)).text, '旧格式记忆一：喜欢简洁');
  assert.equal(store.memories.length, 1);
});

test('an image is offered as an image, and binaries are still announced', async t => {
  const { app, files } = await area(t);
  const access = new FileAccess(app); await access.setRoots([files]);
  const tools = Object.fromEntries(access.tools().map(tool => [tool.name, tool]));
  const run = (name, args) => tools[name].execute('test', args, new AbortController().signal);
  // A real 1x1 PNG. The read tool has to recognise it as an image and hand it over as an
  // attachment; answering with a canned "model cannot see images" note here used to make the
  // app claim a capability the endpoint actually had.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64');
  await writeFile(join(files, 'shot.png'), png);
  const read = await run('file_read', { path: 'shot.png' });
  assert.ok(!read.content.some(block => block.type === 'text' && block.text.includes('\u0000')),
    'raw image bytes must never reach the model as text');
  assert.ok(!read.content.some(block => block.type === 'text' && /图片文件/.test(block.text || '')),
    'reading a picture must not be pre-empted by a canned refusal');
  await writeFile(join(files, 'blob.bin'), Buffer.from([0x01, 0x02, 0x00, 0x03]));
  assert.match((await run('file_read', { path: 'blob.bin' })).content[0].text, /二进制文件/);
  await writeFile(join(files, 'note.txt'), 'plain text\n');
  assert.match((await run('file_read', { path: 'note.txt' })).content[0].text, /plain text/);
});

test('a declared context window wins over the fallback, is clamped and is persisted', async t => {
  const { app } = await area(t);
  const declared = customModelLimits({ baseUrl: 'https://example.com/v1', model: 'custom-model', contextWindow: 200000, maxTokens: 8192 });
  assert.equal(declared.contextWindow, 200000);
  assert.equal(declared.maxTokens, 8192);
  assert.equal(declared.source, 'user-declared');
  // Nonsense declarations are ignored rather than trusted.
  assert.equal(customModelLimits({ baseUrl: 'https://example.com/v1', model: 'x', contextWindow: 10 }).contextWindow, 1000000);
  // Output tokens are always clamped to the effective context window.
  assert.equal(customModelLimits({ baseUrl: 'https://example.com/v1', model: 'x', maxTokens: 500000 }).maxTokens, 500000);
  // A verified catalog entry only loses the values the user actually declared.
  assert.equal(customModelLimits({ baseUrl: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4.1-flash' }).contextWindow, 1000000);
  const upgraded = customModelLimits({ baseUrl: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4.1-flash', contextWindow: 500000 });
  assert.equal(upgraded.contextWindow, 500000);
  assert.equal(upgraded.source, 'bundled-provider-catalog+user-declared');
  const store = new AppStore(app); await store.init();
  await store.saveConfig({ provider: 'pupu-custom', model: 'custom-model', baseUrl: 'https://example.com/v1', api: 'openai-completions', contextWindow: 200000, maxTokens: 8192 });
  const saved = JSON.parse(await readFile(join(app, 'model.json'), 'utf8'));
  assert.equal(saved.contextWindow, 200000);
  assert.equal(saved.maxTokens, 8192);
});

test('weather_query returns an hourly rain window starting at the current hour', async t => {
  const start = Date.parse('2026-10-15T00:00:00Z');
  const times = Array.from({ length: 72 }, (_, index) => new Date(start + index * 3600000).toISOString().slice(0, 16));
  const forecast = { timezone: 'Asia/Shanghai', current: { time: times[10] }, current_units: {}, daily: {}, daily_units: {},
    hourly: { time: times, precipitation: times.map((_, index) => index),
      precipitation_probability: times.map(() => 40), weather_code: times.map(() => 61) } };
  const read = async url => url.includes('geocoding')
    ? { body: JSON.stringify({ results: [{ name: '邵阳市', country: '中国', admin1: '湖南', latitude: 27.2, longitude: 111.4 }] }), fetchedAt: 'test' }
    : { body: JSON.stringify(forecast), fetchedAt: 'test' };
  const weather = new NetworkAccess(read);
  const result = await weather.weather('Shaoyang', 3);
  assert.equal(result.hourly.time.length, 48);
  assert.equal(result.hourly.time[0], times[10]);
  assert.equal(result.hourly.precipitation[0], 10);
  assert.equal(result.hourly.precipitation.length, result.hourly.time.length);
  const without = await weather.weather('Shaoyang', 3, { hourly: false });
  assert.equal(without.hourly, undefined);
  assert.deepEqual(hourlyWindow({ time: ['a', 'b', 'c', 'd'], precipitation: [1, 2, 3, 4] }, 'b', 2).precipitation, [2, 3]);
});

test('finished tasks and unread notices move to the archive instead of being dropped', async t => {
  const { app } = await area(t);
  const now = Date.parse('2026-10-15T04:00:00Z');
  const tasks = Array.from({ length: TASK_HISTORY_LIMIT + 3 }, (_, index) => ({
    id: `task-${index}`, kind: 'reminder', title: `任务${index}`, text: 'test', dueAt: new Date(now).toISOString(),
    repeatMinutes: null, status: 'completed', result: 'done', createdAt: new Date(now).toISOString(),
  }));
  const events = Array.from({ length: EVENT_HISTORY_LIMIT + 4 }, (_, index) => ({
    id: `event-${index}`, taskId: 'task-0', kind: 'reminder', title: 't', text: 'n', createdAt: new Date(now).toISOString(),
  }));
  await writeJson(join(app, 'tasks.json'), { schemaVersion: 1, tasks, events });
  const scheduler = new Scheduler(app, { now: () => now }); await scheduler.init();
  assert.equal(scheduler.tasks.length, TASK_HISTORY_LIMIT);
  assert.equal(scheduler.events.length, EVENT_HISTORY_LIMIT);
  const archive = await readJson(join(app, 'tasks-archive.json'), null);
  assert.equal(archive.tasks.length, 3);
  assert.equal(archive.events.length, 4);
  assert.equal(archive.tasks[0].id, 'task-0', 'the oldest finished task is archived first');
  await scheduler.save();
  assert.equal((await readJson(join(app, 'tasks.json'), null)).tasks.length, TASK_HISTORY_LIMIT);
});

test('a stale capability sentence is stripped by shape, whatever the surrounding copy', () => {
  const legacy = '你是 Pupu，温暖。当前可以聊天和保存用户明确要求记住的内容；尚未提供的电脑操作能力不能声称拥有。说话简洁。';
  const cleaned = stripStaleCapabilityClaims(legacy);
  assert.ok(!cleaned.includes('当前可以聊天和保存'));
  assert.ok(!cleaned.includes('尚未提供的电脑操作能力'));
  assert.ok(cleaned.includes('说话简洁'), 'the rest of the persona must survive');
  const current = '你是 Pupu。具体能力和文件访问范围以实时运行信息及已提供工具为准。';
  assert.equal(stripStaleCapabilityClaims(current), current);
});

test('the command cache can never be committed', async () => {
  const ignore = await readFile(new URL('../../.gitignore', import.meta.url), 'utf8');
  assert.match(ignore, /^\.pupu-runtime\/$/m);
});

test('an archived task still names its session', async t => {
  const { app } = await area(t);
  const { taskSessionTitles } = await import('../store/history.mjs');
  const sessionDir = join(app, 'sessions');
  await mkdir(sessionDir, { recursive: true });
  await writeFile(join(sessionDir, 'a.jsonl'), '');
  await writeJson(join(app, 'tasks.json'), { tasks: [] });
  await writeJson(join(app, 'tasks-archive.json'), { tasks: [{ id: 'old', title: '归档任务' }] });
  await writeJson(join(app, 'task-session-old.json'), { path: join(sessionDir, 'a.jsonl') });
  const titles = await taskSessionTitles(app);
  assert.ok([...titles.values()].includes('归档任务'), 'archived tasks must still label their session');
});

test('model setup retains capacity only for the same provider endpoint and model', async t => {
  const { app } = await area(t);
  const { Companion } = await import('../agent/companion.mjs');
  const store = new AppStore(app); await store.init();
  await store.saveConfig({ provider: 'pupu-custom', model: 'custom-model', baseUrl: 'https://example.com/v1',
    api: 'openai-completions', contextWindow: 200000, maxTokens: 8192 });
  const companion = new Companion(store, { modelNames: () => ['custom-model'] });
  const configure = async (provider, url, model) => {
    await companion.send('设置模型'); await companion.send(provider);
    if (url) { await companion.send(url);
      // Unknown protocol (/v1) asks first, then the model name.
      if (companion.stage === 'api') await companion.send('默认'); }
    await companion.send(model);
    return companion.pending;
  };
  assert.equal((await configure('自定义服务', 'https://example.com/v1/', 'custom-model')).contextWindow, 200000);
  assert.equal((await configure('自定义服务', 'https://other.example/v1', 'custom-model')).contextWindow, undefined);
  assert.equal((await configure('自定义服务', 'https://example.com/v1', 'other-model')).contextWindow, undefined);
  const changed = await configure('DeepSeek', null, 'custom-model');
  assert.equal(changed.baseUrl, undefined);
  assert.equal(changed.contextWindow, undefined);
});

test('failed archive persistence keeps tasks and notices available for retry', async t => {
  const { app } = await area(t);
  const scheduler = new Scheduler(app);
  scheduler.tasks = Array.from({ length: TASK_HISTORY_LIMIT + 2 }, (_, i) => ({ id: `t${i}`, status: 'completed' }));
  scheduler.events = Array.from({ length: EVENT_HISTORY_LIMIT + 2 }, (_, i) => ({ id: `e${i}` }));
  await writeFile(join(app, 'tasks-archive.json'), '{broken');
  await assert.rejects(scheduler.save(), /JSON_DAMAGED/);
  assert.equal(scheduler.tasks.length, TASK_HISTORY_LIMIT + 2);
  assert.equal(scheduler.events.length, EVENT_HISTORY_LIMIT + 2);
  await writeFile(join(app, 'tasks-archive.json'), JSON.stringify({ tasks: [], events: [] }));
  await Promise.all([scheduler.save(), scheduler.save(), scheduler.save()]);
  const archive = await readJson(join(app, 'tasks-archive.json'));
  assert.equal(archive.tasks.length, 2);
  assert.equal(archive.events.length, 2);
  // Simulate restart after archive commit but before the live file was replaced.
  scheduler.tasks.unshift(...archive.tasks); scheduler.events.unshift(...archive.events);
  await scheduler.save();
  assert.equal((await readJson(join(app, 'tasks-archive.json'))).tasks.length, 2);
});

test('hourly data never falls back to past hours when the forecast is exhausted', () => {
  assert.deepEqual(hourlyWindow({ time: ['2026-10-15T00:00'], precipitation: [8] }, '2026-10-16T00:00').time, []);
});

test('file_edit refuses the explanatory placeholder instead of overwriting binary content', async t => {
  const { app, files } = await area(t);
  const access = new FileAccess(app); await access.setRoots([files]);
  const tools = Object.fromEntries(access.tools().map(tool => [tool.name, tool]));
  for (const name of ['image.png', 'data.bin']) {
    const path = join(files, name), original = Buffer.from([1, 0, 2, 3]);
    await writeFile(path, original);
    const notice = (await tools.file_read.execute('read', { path })).content[0].text;
    await assert.rejects(tools.file_edit.execute('edit', { path, edits: [{ oldText: notice, newText: 'oops' }] }), /不能使用文本编辑/);
    assert.deepEqual(await readFile(path), original);
  }
});

test('memory migration preserves malformed source and makes duplicate IDs individually addressable', async t => {
  const { app } = await area(t);
  for (const stored of [{ unexpected: 'value' }, [{ text: 'good' }, { unexpected: 'bad' }]]) {
    const source = JSON.stringify(stored);
    await writeFile(join(app, 'memory.json'), source);
    await assert.rejects(new AppStore(app).init(), /MEMORY_DAMAGED/);
    assert.equal(await readFile(join(app, 'memory.json'), 'utf8'), source);
  }
  await writeFile(join(app, 'memory.json'), JSON.stringify([{ id: 'same', text: 'one' }, { id: 'same', text: 'two' }]));
  const store = new AppStore(app); await store.init();
  assert.equal(new Set(store.memories.map(m => m.id)).size, 2);
  await store.forget(store.memories[0].id);
  assert.equal(store.memories.length, 1);
  assert.equal(store.memories[0].text, 'two');
});

// Who did the work doesn't matter to the user: project sessions, workers, scheduled tasks are all me.
// Calling them it makes the user track strangers. The rule must be in the prompt,
// not my memory.
test('the system prompt speaks as one person, not a cast of helpers', async () => {
  const source = await readFile(new URL('../agent/pi-engine.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes('说话只用第一人称'), 'the rule itself must exist');
  assert.ok(source.includes('${oneVoice}'), 'and it must actually reach the prompt');
});
