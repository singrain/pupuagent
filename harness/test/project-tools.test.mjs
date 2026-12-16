import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PiEngine } from '../agent/pi-engine.mjs';
import { AppStore } from '../store.mjs';
import { FileAccess } from '../store/files.mjs';
import { CommandAccess } from '../tool/commands.mjs';
import { ProjectRuns, projectTools } from '../store/projects.mjs';

const config = { provider: 'deepseek', model: 'deepseek-chat' };
const items = [
  { id: 'main', title: '主会话', kind: 'chat', isDefault: true },
  { id: 'xhs', title: '小红书小工具开发', kind: 'project', project: { root: '/tmp/xhs', brief: '小工具' } },
];

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-project-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'sessions'), { recursive: true });
  const store = new AppStore(root);
  await store.init();
  const engine = new PiEngine(store);
  await engine.init();
  engine.files = new FileAccess(join(root, 'private'));
  engine.commands = new CommandAccess(engine.files, async () => { throw new Error('NO_HOST_CALL'); });
  const runs = new ProjectRuns(root, {
    history: { inventory: async () => ({ items }), target: async id => ({ id, path: join(root, 'sessions', `${id}.json`) }) },
    runWorker: async () => {},
  });
  return { root, engine, store, runs };
}

const names = tools => tools.map(tool => tool.name);

test('the dispatcher gets both project tools; a delegated worker gets neither', async t => {
  const f = await fixture(t);
  const tools = projectTools(f.runs);
  const dispatcher = names(f.engine.collectTools(config, { options: {}, projectTools: tools }));
  assert.ok(dispatcher.includes('delegate_project'));
  assert.ok(dispatcher.includes('project_report'));

  // Worker side: no delegation, no memory writes, no cards — nobody is watching.
  const worker = names(f.engine.collectTools(config, { options: { delegated: true }, projectTools: tools }));
  assert.ok(!worker.includes('delegate_project'));
  assert.ok(!worker.includes('project_report'));
  assert.ok(!worker.includes('remember_fact'));
  assert.ok(!worker.includes('edit_memory'));
  assert.ok(!worker.includes('ask_choice'));
  // Work tools remain (weather needs no authorized folder)
  assert.ok(worker.includes('weather_query'));

  // Project sessions don't have both doors
  const project = names(f.engine.collectTools(config, { options: {} }));
  assert.ok(!project.includes('delegate_project'));
});

test('delegating answers with a run id at once, never with the finished work', async t => {
  const f = await fixture(t);
  const [delegate] = projectTools(f.runs);
  const result = JSON.parse((await delegate.execute('id', { project: '小红书小工具开发', task: '补关注入口' })).content[0].text);
  assert.equal(result.accepted, true);
  assert.match(result.runId, /^run-/);
  assert.equal(result.projectId, 'xhs');
  assert.equal(result.workspace, '/tmp/xhs');
  // Delegation is not done: the ledger can only say running now.
  assert.equal(result.status, undefined);
  const [run] = await f.runs.list();
  assert.equal(run.status, 'running');
});

test('a refused delegation says which project was wrong, not a generic failure', async t => {
  const f = await fixture(t);
  const [delegate] = projectTools(f.runs);
  await assert.rejects(delegate.execute('id', { project: '小红书', task: '补关注入口' }), error => {
    assert.equal(error.code, 'PROJECT_NOT_FOUND');
    assert.match(error.message, /小红书小工具开发/);
    return true;
  });
});

test('the report lists projects and carries the worker\'s own words back', async t => {
  const f = await fixture(t);
  const [delegate, report] = projectTools(f.runs);
  const roster = JSON.parse((await report.execute('id', {})).content[0].text);
  assert.deepEqual(roster.roster.map(p => p.id), ['xhs']);

  const { runId } = JSON.parse((await delegate.execute('id', { project: 'xhs', task: '补关注入口' })).content[0].text);
  await f.runs.finish(runId, { status: 'done', summary: '补好了，测试 23 项全绿。' });
  const detail = JSON.parse((await report.execute('id', { runId })).content[0].text);
  assert.equal(detail.status, 'done');
  assert.equal(detail.report, '补好了，测试 23 项全绿。');
  assert.equal(detail.workspace, '/tmp/xhs');

  const list = JSON.parse((await report.execute('id', {})).content[0].text);
  assert.equal(list.runs.length, 1);
  assert.equal(list.runs[0].runId, runId);
});
