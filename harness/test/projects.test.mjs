import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MAX_WORKERS, ProjectRuns, createAnnouncer, createRunWorker, resolveProject } from '../store/projects.mjs';

const items = [
  { id: 'main', title: '主会话', kind: 'chat', isDefault: true },
  { id: 'xhs', title: '小红书小工具开发', kind: 'project', project: { root: '/tmp/xhs', brief: '小工具' } },
  { id: 'app', title: 'APP 开发', kind: 'project', project: { root: '/tmp/app', brief: '客户端' } },
];

/** Sync-throw cases: assert the code yourself since assert.throws gives no error object. */
function fails(fn, code) {
  try {
    fn();
  } catch (error) {
    assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}：${error.message}`);
    return error;
  }
  throw new Error(`没有拒绝（期望 ${code}）`);
}

/** Async rejection cases: start is async, sync assert.throws cannot catch it. */
async function rejects(fn, code) {
  try {
    await fn();
  } catch (error) {
    assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}：${error.message}`);
    return error;
  }
  throw new Error(`没有拒绝（期望 ${code}）`);
}

/** Let the background promise finish: the worker is async and the ledger write waits a tick. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

async function fixture({ table = items, runWorker = async () => {}, onFinish } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-delegate-'));
  await mkdir(join(root, 'sessions'), { recursive: true });
  await writeFile(join(root, 'memory.json'), '[]');
  const spawned = [];
  const runs = new ProjectRuns(root, {
    history: { inventory: async () => ({ items: table }), target: async id => ({ id, path: join(root, 'sessions', `${id}.json`) }) },
    runWorker: async run => {
      spawned.push(run);
      await runWorker(run);
    },
    onFinish,
  });
  return { root, runs, spawned, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('a project is resolved by id, never by an approximate name', () => {
  assert.equal(resolveProject(items, 'xhs').id, 'xhs');
  assert.equal(resolveProject(items, '小红书小工具开发').id, 'xhs');
  // Unknown name means none — never pick the closest
  fails(() => resolveProject(items, '小红书'), 'PROJECT_NOT_FOUND');
  // The main session has no project identity, so nothing to delegate to
  fails(() => resolveProject(items, 'main'), 'PROJECT_NOT_FOUND');
  fails(() => resolveProject(items, ''), 'PROJECT_REQUIRED');
});

test('two projects sharing a name is refused, and an id still works', () => {
  const twins = [
    { id: 'a', title: '同名', kind: 'project' },
    { id: 'b', title: '同名', kind: 'project' },
  ];
  fails(() => resolveProject(twins, '同名'), 'PROJECT_AMBIGUOUS');
  assert.equal(resolveProject(twins, 'b').id, 'b');
});

test('delegation returns immediately with a run id, and the workspace travels with it', async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const run = await f.runs.start({ project: 'xhs', task: '把关注作者补上' });
  assert.match(run.runId, /^run-/);
  assert.equal(run.status, 'running');
  assert.equal(run.workspace, '/tmp/xhs');
  await settle();
  assert.equal(f.spawned.length, 1);
  assert.equal(f.spawned[0].task, '把关注作者补上');
  assert.equal(f.spawned[0].projectId, 'xhs');
});

test('one conversation keeps one worker, and the whole machine keeps three', async t => {
  // Deliberately unfinished on this session: busy only when truly running.
  const f = await fixture({ runWorker: () => new Promise(() => {}) });
  t.after(f.cleanup);
  await f.runs.start({ project: 'xhs', task: '先做一件' });
  await rejects(() => f.runs.start({ project: 'xhs', task: '再来一件' }), 'DELEGATION_BUSY');

  // Swap in a bigger project table: xhs counts too; two more reach the limit.
  const many = await fixture({
    table: [...items, ...Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, title: `项目 ${i}`, kind: 'project' }))],
    runWorker: () => new Promise(() => {}),
  });
  t.after(many.cleanup);
  await many.runs.start({ project: 'p0', task: '一' });
  await many.runs.start({ project: 'p1', task: '二' });
  await many.runs.start({ project: 'p2', task: '三' });
  assert.equal(MAX_WORKERS, 3, '上限变了就得同步这条断言');
  await rejects(() => many.runs.start({ project: 'p3', task: '四' }), 'DELEGATION_LIMIT');
});

test('a worker that blows up turns into a failed run, not a phantom', async t => {
  const f = await fixture({
    runWorker: () => {
      throw new Error('model offline');
    },
  });
  t.after(f.cleanup);
  // The delegation still succeeds: the main session must not hang on the failure.
  const run = await f.runs.start({ project: 'xhs', task: '做点事' });
  await settle();
  const checked = await f.runs.status(run.runId);
  assert.equal(checked.status, 'failed');
  assert.match(checked.error, /model offline/);
  // Failures take no slot: the same session can be delegated again at once.
  await f.runs.start({ project: 'xhs', task: '重试一次' });
});

test('finishing is one way, and a real report is capped', async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const run = await f.runs.start({ project: 'app', task: '检查打包' });
  await settle();
  const done = await f.runs.finish(run.runId, { status: 'done', summary: '改完了，测试通过。' });
  assert.equal(done.status, 'done');
  assert.equal(done.summary, '改完了，测试通过。');

  // A late second finish must not overwrite an existing result.
  const again = await f.runs.finish(run.runId, { status: 'failed', error: 'oops' });
  assert.equal(again.status, 'done');
  assert.equal(again.summary, '改完了，测试通过。');

  const long = await f.runs.start({ project: 'app', task: '第二件' });
  await settle();
  const capped = await f.runs.finish(long.runId, { status: 'done', summary: 'x'.repeat(5000) });
  assert.equal(capped.summary.length, 1200);
});

test('a run left behind by a restarted process reads as interrupted', async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const run = await f.runs.start({ project: 'xhs', task: '会中断的一件' });
  await settle();
  // A fresh ledger after restart: still says running, but this process isn't running it.
  const fresh = new ProjectRuns(f.root, {
    history: { inventory: async () => ({ items }), target: async id => ({ id, path: join(f.root, 'sessions', `${id}.json`) }) },
    runWorker: async () => {},
  });
  const checked = await fresh.status(run.runId);
  assert.equal(checked.status, 'failed');
  assert.equal(checked.error, 'INTERRUPTED');
  // And it no longer holds the session.
  await fresh.start({ project: 'xhs', task: '换个新的' });
});

test('a real report is the worker\'s own words, stored verbatim', async t => {
  const f = await fixture({
    runWorker: async run => {
      await f.runs.finish(run.runId, { status: 'done', summary: '  补齐了关注入口，测试 23 项全绿。  ' });
    },
  });
  t.after(f.cleanup);
  const run = await f.runs.start({ project: 'xhs', task: '补关注' });
  await settle();
  const checked = await f.runs.status(run.runId);
  assert.equal(checked.status, 'done');
  assert.equal(checked.summary, '补齐了关注入口，测试 23 项全绿。');
  const raw = JSON.parse(await readFile(join(f.root, 'project-runs', `${run.runId}.json`), 'utf8'));
  assert.equal(raw.summary, checked.summary);
});

test('a running job says how long it has been quiet, not just "running"', async t => {
  const f = await fixture({ runWorker: () => new Promise(() => {}) });
  t.after(f.cleanup);
  const run = await f.runs.start({ project: 'xhs', task: '核对关注入口' });
  // Just started: just heartbeat, so quiet time should be tiny.
  const fresh = await f.runs.status(run.runId);
  assert.equal(fresh.status, 'running');
  assert.ok(fresh.idleSeconds <= 1, `刚派出去就说闲置 ${fresh.idleSeconds}s`);

  // Move the heartbeat 40s back: the ledger must report 40s of silence.
  const file = join(f.root, 'project-runs', `${run.runId}.json`);
  const record = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...record, updatedAt: new Date(Date.now() - 40_000).toISOString() }));
  const stale = await f.runs.status(run.runId);
  assert.ok(stale.idleSeconds >= 39, `闲置时间算错了：${stale.idleSeconds}`);
});

test('a heartbeat is throttled and never touches a finished run', async t => {
  const f = await fixture({ runWorker: () => new Promise(() => {}) });
  t.after(f.cleanup);
  const run = await f.runs.start({ project: 'xhs', task: '核对入口' });
  // The second heartbeat within 5s is not written (many deltas per turn).
  assert.equal(await f.runs.touch(run.runId), null);
  const done = await f.runs.finish(run.runId, { status: 'done', summary: '好了' });
  const before = JSON.parse(await readFile(join(f.root, 'project-runs', `${run.runId}.json`), 'utf8')).updatedAt;
  await f.runs.touch(run.runId);
  const after = JSON.parse(await readFile(join(f.root, 'project-runs', `${run.runId}.json`), 'utf8')).updatedAt;
  assert.equal(after, before);
  assert.equal(done.status, 'done');
});

// Finished is not reported: unreported receipts surface on their own in the next main turn.
test('a finished job stays pending until it is actually reported', async t => {
  const f = await fixture({
    runWorker: async run => {
      await f.runs.finish(run.runId, { status: 'done', summary: '赞赏接上了，84 项全绿。' });
    },
  });
  t.after(f.cleanup);
  const run = await f.runs.start({ project: 'xhs', task: '接赞赏' });
  await settle();

  const before = await f.runs.notes();
  assert.equal(before.ids.length, 1);
  assert.match(before.text, /赞赏接上了/);
  assert.match(before.text, /小红书/);
  // One persona in front of the user: these receipts are my own work, not their reports.
  assert.match(before.text, /我分头做的那部分做完了/);
  assert.ok(!/它们|执行体/.test(before.text));

  await f.runs.reported(before.ids);
  // Report once, not every turn.
  assert.equal((await f.runs.notes()).text, '');
  assert.equal((await f.runs.unreported()).length, 0);
});

test('a job still running is not a report yet', async t => {
  const f = await fixture({ runWorker: () => new Promise(() => {}) });
  t.after(f.cleanup);
  await f.runs.start({ project: 'xhs', task: '接到一半' });
  assert.equal((await f.runs.notes()).text, '');
});

// The worker's classic fake failure: a fresh engine instance starts with empty roots
// and answers no file access this turn.
test('the worker inherits the dispatcher\'s folders and command channel', async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const files = { roots: ['/Volumes/Project'] };
  const commands = { tools: () => [] };
  const seen = [];
  const worker = {
    init: async () => {},
    run: async (config, key, task, onDelta, probe, options) => {
      seen.push({ task, options, files: worker.files, commands: worker.commands });
      return { text: '看过了，三处都在。' };
    },
    dispose: async () => {},
  };
  const runWorker = createRunWorker({
    store: { config: { provider: 'deepseek', model: 'deepseek-chat' } },
    engine: { files, commands },
    history: { target: async id => ({ id, path: `/sessions/${id}.json` }) },
    runs: () => f.runs,
    key: () => 'test-key',
    createEngine: () => worker,
  });
  const run = await f.runs.start({ project: 'xhs', task: '核对关注入口' });
  await runWorker({ ...run, task: '核对关注入口' });
  assert.equal(seen.length, 1);
  // Same pair of instances, not a fresh shell — what this test is really watching.
  assert.equal(seen[0].files, files);
  assert.equal(seen[0].commands, commands);
  assert.equal(seen[0].options.delegated, true);
  assert.equal(seen[0].options.existingSession.path, '/sessions/xhs.json');
  // The receipt lands in the ledger, not just in memory.
  const checked = await f.runs.status(run.runId);
  assert.equal(checked.status, 'done');
  assert.equal(checked.summary, '看过了，三处都在。');
});

// The other half of nobody reports: the callback is where the chain starts.
test('finishing hands the run to the conversation once', async t => {
  const seen = [];
  const f = await fixture({
    onFinish: run => seen.push(run),
    runWorker: async run => {
      await f.runs.finish(run.runId, { status: 'done', summary: '赞赏接上了。' });
    },
  });
  t.after(f.cleanup);
  await f.runs.start({ project: 'xhs', task: '接赞赏' });
  await settle();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].status, 'done');
  assert.equal(seen[0].notified, false, 'it is not reported yet, just finished');
});

test('prepareTurn blocks chatting in a project that has a live background worker and keeps delegation main-only', async t => {
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const f = await fixture({ runWorker: () => hold });
  t.after(async () => { release(); await settle(); await f.cleanup(); });

  const running = await f.runs.start({ project: 'xhs', task: '后台改样式' });
  // A project session with a background run must not be chat meanwhile: two engines writing one .jsonl.
  const busyErr = await rejects(
    () => f.runs.prepareTurn({ sessionId: 'xhs', defaultId: 'main' }),
    'PROJECT_BUSY',
  );
  assert.ok(busyErr.message.includes(running.runId));

  // Let the job finish to produce an unreported receipt.
  await f.runs.finish(running.runId, { status: 'done', summary: '样式改好了。' });
  release();
  await settle();

  // On another project or remote session: no delegation tools and no receipts taken early.
  const subTurn = await f.runs.prepareTurn({ sessionId: 'app', defaultId: 'main' });
  assert.equal(subTurn.isMain, false);
  assert.equal(subTurn.projectTools.length, 0);
  assert.equal(subTurn.delegationNotes, '');
  assert.equal(subTurn.reportedIds.length, 0);

  // Out and about (phone/web) on the main session is the same dispatcher: tools and receipts allowed.
  const remoteTurn = await f.runs.prepareTurn({ sessionId: 'main', defaultId: 'main', remoteSession: true });
  assert.equal(remoteTurn.isMain, true);
  assert.equal(remoteTurn.projectTools.length, 2);
  assert.deepEqual(remoteTurn.reportedIds, [running.runId]);

  // But remote on a project session is not: a delegated side cannot delegate.
  const remoteSub = await f.runs.prepareTurn({ sessionId: 'app', defaultId: 'main', remoteSession: true });
  assert.equal(remoteSub.isMain, false);
  assert.equal(remoteSub.projectTools.length, 0);

  // Back on the Mac main session: delegation tools and the receipt intact.
  const mainTurn = await f.runs.prepareTurn({ sessionId: 'main', defaultId: 'main' });
  assert.equal(mainTurn.isMain, true);
  assert.equal(mainTurn.projectTools.length, 2);
  assert.ok(mainTurn.delegationNotes.includes('样式改好了。'));
  assert.deepEqual(mainTurn.reportedIds, [running.runId]);
});

test('createAnnouncer defers while pending, skips already-reported runs, and binds to the main session', async t => {
  const f = await fixture({
    runWorker: async run => {
      await f.runs.finish(run.runId, { status: 'done', summary: '图标换好了。' });
    },
  });
  t.after(f.cleanup);

  const calls = [];
  const companion = { key: 'k', pending: { stage: 'setup' } };
  let queue = Promise.resolve();
  const announce = createAnnouncer({
    store: { config: { provider: 'deepseek', model: 'deepseek-chat' } },
    companion,
    engine: {
      run: async (config, key, prompt, onDelta, probe, options) => {
        calls.push({ prompt, options });
        return { text: '图标我换好了。' };
      },
    },
    history: {
      inventory: async () => ({
        defaultId: 'main',
        activeId: 'xhs', // even with a project session in front, announcements bind to main
        items: [
          { id: 'main', title: '主会话', kind: 'chat', isDefault: true, path: '/sessions/main.jsonl' },
          { id: 'xhs', title: '小红书', kind: 'project', isDefault: false, path: '/sessions/xhs.jsonl' },
        ],
      }),
    },
    runs: () => f.runs,
    enqueue: fn => { queue = queue.then(fn, fn); return queue; },
  });

  const run1 = await f.runs.start({ project: 'xhs', task: '换图标' });
  await settle();
  const finished1 = await f.runs.status(run1.runId);

  // 1) companion.pending true means don't interrupt but don't drop; report after flush.
  await announce(finished1);
  assert.equal(calls.length, 0);
  companion.pending = null;
  await announce.flush();
  await queue;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options?.existingSession?.id, 'main');
  assert.equal((await f.runs.status(run1.runId)).notified, true);

  // 2) Already reported (e.g. the main turn ahead reported it): announce must not say it twice.
  await announce(finished1);
  await queue;
  assert.equal(calls.length, 1);
});

