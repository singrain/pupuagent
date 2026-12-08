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

/** 同步抛错的用例：拿 code 来断言。assert.throws 不返回错误对象，这里自己接。 */
function fails(fn, code) {
  try {
    fn();
  } catch (error) {
    assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}：${error.message}`);
    return error;
  }
  throw new Error(`没有拒绝（期望 ${code}）`);
}

/** 异步拒绝的用例。start 是 async，同步的 assert.throws 抓不到它。 */
async function rejects(fn, code) {
  try {
    await fn();
  } catch (error) {
    assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}：${error.message}`);
    return error;
  }
  throw new Error(`没有拒绝（期望 ${code}）`);
}

/** 让后台那条 promise 走完：执行体是异步的，账本落盘要等它一拍。 */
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
  // 名字对不上就是没有，不挑最像的
  fails(() => resolveProject(items, '小红书'), 'PROJECT_NOT_FOUND');
  // 主会话没有项目身份，也就无从派给它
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
  // 这条会话上的一件故意不结束：只有在真的还在跑时才谈得上“忙”。
  const f = await fixture({ runWorker: () => new Promise(() => {}) });
  t.after(f.cleanup);
  await f.runs.start({ project: 'xhs', task: '先做一件' });
  await rejects(() => f.runs.start({ project: 'xhs', task: '再来一件' }), 'DELEGATION_BUSY');

  // 换成一张更大的项目表：已有的 xhs 也算一件，再填两件就到上限。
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
  // 派活本身照样成功：主会话不该因为对方起不来就卡住
  const run = await f.runs.start({ project: 'xhs', task: '做点事' });
  await settle();
  const checked = await f.runs.status(run.runId);
  assert.equal(checked.status, 'failed');
  assert.match(checked.error, /model offline/);
  // 失败不占名额：同一条会话可以立刻再派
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

  // 迟到的第二次收尾不能把已有结果盖掉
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
  // 重启后的新账本：目录里还写着 running，但这个进程并没有在跑它
  const fresh = new ProjectRuns(f.root, {
    history: { inventory: async () => ({ items }), target: async id => ({ id, path: join(f.root, 'sessions', `${id}.json`) }) },
    runWorker: async () => {},
  });
  const checked = await fresh.status(run.runId);
  assert.equal(checked.status, 'failed');
  assert.equal(checked.error, 'INTERRUPTED');
  // 而且它不再占着这条会话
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
  // 刚开始跑：刚心跳过，空闲时间应当很小
  const fresh = await f.runs.status(run.runId);
  assert.equal(fresh.status, 'running');
  assert.ok(fresh.idleSeconds <= 1, `刚派出去就说闲置 ${fresh.idleSeconds}s`);

  // 把心跳拉到 40 秒前：账本必须能说出“它已经 40 秒没动静了”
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
  // 5 秒内的第二次心跳不再写盘（一轮里 delta 很多，不值得每条都落）
  assert.equal(await f.runs.touch(run.runId), null);
  const done = await f.runs.finish(run.runId, { status: 'done', summary: '好了' });
  const before = JSON.parse(await readFile(join(f.root, 'project-runs', `${run.runId}.json`), 'utf8')).updatedAt;
  await f.runs.touch(run.runId);
  const after = JSON.parse(await readFile(join(f.root, 'project-runs', `${run.runId}.json`), 'utf8')).updatedAt;
  assert.equal(after, before);
  assert.equal(done.status, 'done');
});

// 跑完了不等于交代了：没被报过的回执要在主会话下一轮自己冒出来。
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
  // 用户面前只有一个人格：这些回执是我分头做的活，不是「它们」交来的报告。
  assert.match(before.text, /我分头做的那部分做完了/);
  assert.ok(!/它们|执行体/.test(before.text));

  await f.runs.reported(before.ids);
  // 报过一次就不再提，否则每轮都在催同一件事
  assert.equal((await f.runs.notes()).text, '');
  assert.equal((await f.runs.unreported()).length, 0);
});

test('a job still running is not a report yet', async t => {
  const f = await fixture({ runWorker: () => new Promise(() => {}) });
  t.after(f.cleanup);
  await f.runs.start({ project: 'xhs', task: '接到一半' });
  assert.equal((await f.runs.notes()).text, '');
});

// 执行体最容易出的假故障：新引擎实例自己 init 出来是空的授权目录，于是回一句
// 「本轮没有文件读取能力」，看起来像模型能力不行，其实是没接上主引擎的 roots。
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
  // 同一对实例，而不是自己的空壳——这是这条用例真正盯的东西
  assert.equal(seen[0].files, files);
  assert.equal(seen[0].commands, commands);
  assert.equal(seen[0].options.delegated, true);
  assert.equal(seen[0].options.existingSession.path, '/sessions/xhs.json');
  // 回执落到账本上，不是只在内存里说了一声
  const checked = await f.runs.status(run.runId);
  assert.equal(checked.status, 'done');
  assert.equal(checked.summary, '看过了，三处都在。');
});

// 「做完没人说」的另一半：账本上写了不算交代，得让主会话知道。回调是那条链的起点。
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
  // 正在后台跑派活的项目会话不能同时在前台聊，否则两个引擎实例会同时写同一份 .jsonl
  const busyErr = await rejects(
    () => f.runs.prepareTurn({ sessionId: 'xhs', defaultId: 'main' }),
    'PROJECT_BUSY',
  );
  assert.ok(busyErr.message.includes(running.runId));

  // 先让这件活做完，产生一条待通报回执
  await f.runs.finish(running.runId, { status: 'done', summary: '样式改好了。' });
  release();
  await settle();

  // 切在别的项目会话或远程会话时：既不能拿到派活工具，也不能把待通报回执提前领走
  const subTurn = await f.runs.prepareTurn({ sessionId: 'app', defaultId: 'main' });
  assert.equal(subTurn.isMain, false);
  assert.equal(subTurn.projectTools.length, 0);
  assert.equal(subTurn.delegationNotes, '');
  assert.equal(subTurn.reportedIds.length, 0);

  // 人在外面（手机远程 / 企业微信）停在主会话上，就是同一个调度方：派活口子要给，回执也要给。
  const remoteTurn = await f.runs.prepareTurn({ sessionId: 'main', defaultId: 'main', remoteSession: true });
  assert.equal(remoteTurn.isMain, true);
  assert.equal(remoteTurn.projectTools.length, 2);
  assert.deepEqual(remoteTurn.reportedIds, [running.runId]);

  // 但远程停在项目会话上时仍然不行：项目会话是被派活的一方，不能自己再派。
  const remoteSub = await f.runs.prepareTurn({ sessionId: 'app', defaultId: 'main', remoteSession: true });
  assert.equal(remoteSub.isMain, false);
  assert.equal(remoteSub.projectTools.length, 0);

  // 回到 Mac 主会话：拿到派活工具，且刚才那条回执完好无损地交到主会话手上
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
        activeId: 'xhs', // 哪怕前台正停在项目会话，通报也必须绑回 main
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

  // 1) companion.pending 为真时不抢话，但不能丢；flush 之后补报，且显式落到主会话
  await announce(finished1);
  assert.equal(calls.length, 0);
  companion.pending = null;
  await announce.flush();
  await queue;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options?.existingSession?.id, 'main');
  assert.equal((await f.runs.status(run1.runId)).notified, true);

  // 2) 已经报过的（比如排在前面的主会话那一轮顺带报掉了），轮到 announce 时不再说第二遍
  await announce(finished1);
  await queue;
  assert.equal(calls.length, 1);
});

