import assert from 'node:assert/strict';
import { test } from 'node:test';
import { condenseEvidence, parseVerdict, reviewPrompt, Judge } from '../judge.mjs';

/// Three things about the judge: how evidence is trimmed, how the verdict is read, how failure counts.
///
/// Guards that the judge never vouches for the doer: unreadable replies and judge failures
/// both count as not done.

test('没有工具记录时如实说没有，而不是空着', () => {
  assert.match(condenseEvidence([]), /没有任何工具执行记录/);
  assert.match(condenseEvidence(null), /没有任何工具执行记录/);
});

test('失败的记录优先保留', () => {
  const log = [
    ...Array.from({ length: 20 }, (_, i) => ({ tool: `read${i}`, ok: true, output: 'ok' })),
    { tool: 'flutterw test', ok: false, output: '3 failing' },
  ];
  const text = condenseEvidence(log);
  assert.match(text, /flutterw test/);
  assert.match(text, /3 failing/);
  // Only 8 passing records are kept, not all 20.
  assert.ok(!text.includes('read0'));
});

test('单条输出过长会被截断', () => {
  const log = [{ tool: 'x', ok: true, output: 'A'.repeat(9000) }];
  const text = condenseEvidence(log);
  assert.ok(text.length < 4000, `太长：${text.length}`);
  assert.match(text, /已截断/);
});

test('met 被读成 met', () => {
  const r = parseVerdict('VERDICT: met\nREASON: 测试全过\nMISSING: none');
  assert.equal(r.verdict, 'met');
  assert.equal(r.missing, 'none');
  assert.equal(r.parsed, true);
});

test('not_met 的几种写法都认', () => {
  for (const raw of ['not_met', 'not met', 'not-met', 'NOT_MET']) {
    assert.equal(parseVerdict(`VERDICT: ${raw}\nREASON: x`).verdict, 'not_met', raw);
  }
});

test('impossible 单独一档，不混进未达成', () => {
  assert.equal(parseVerdict('VERDICT: impossible\nREASON: 环境缺依赖').verdict, 'impossible');
});

test('读不懂的回答按未达成算，不放行', () => {
  const r = parseVerdict('我觉得差不多可以了');
  assert.equal(r.verdict, 'not_met');
  assert.equal(r.parsed, false);
  assert.match(r.reason, /没有给出明确结论/);
});

test('空回答也按未达成算', () => {
  assert.equal(parseVerdict('').verdict, 'not_met');
  assert.equal(parseVerdict(null).verdict, 'not_met');
});

test('判官自己抛错时按未达成算，绝不因为出错而放行', async () => {
  const judge = new Judge({ generate: async () => { throw new Error('网络断了'); } });
  const r = await judge.review({ request: 'x', claim: 'done', evidence: [] });
  assert.equal(r.verdict, 'not_met');
  assert.match(r.reason, /判断失败/);
});

test('超过次数上限后交回用户，不再空转', async () => {
  const judge = new Judge({ generate: async () => 'VERDICT: not_met\nREASON: 还差一点', limit: 2 });
  await judge.review({ request: 'x', claim: 'a', evidence: [] });
  await judge.review({ request: 'x', claim: 'b', evidence: [] });
  const third = await judge.review({ request: 'x', claim: 'c', evidence: [] });
  assert.equal(third.verdict, 'impossible');
  assert.match(third.reason, /2 轮/);
});

test('prompt 里带上了原始要求、清单和证据', () => {
  const prompt = reviewPrompt({
    request: '修一下思考链',
    plan: { steps: [{ step: '改引擎', status: 'completed' }] },
    claim: '都好了',
    evidence: '✔ flutterw test\n874 tests, 870 pass',
  });
  assert.match(prompt, /修一下思考链/);
  assert.match(prompt, /改引擎/);
  assert.match(prompt, /870 pass/);
  // Must explicitly demand criticism, not confirmation.
  assert.match(prompt, /找出还没完成的地方/);
  assert.match(prompt, /拿不准就判未达成/);
});

test('判据不绑定任务类型：换一件完全不相干的活，规则照样成立', () => {
  const prompt = reviewPrompt({
    request: '把这三张图的背景换成白色，然后整理成一个文件夹',
    plan: null,
    claim: '做完了',
    evidence: '✔ file_write\n只写了一张',
  });
  // All four general criteria present, none code-only.
  assert.match(prompt, /有对应吗/);
  assert.match(prompt, /数得上吗/);
  assert.match(prompt, /都碰到了吗/);
  assert.match(prompt, /结果是真的吗/);
  // Must not hard-code criteria for one kind of work.
  assert.doesNotMatch(prompt, /测试通过/);
  assert.doesNotMatch(prompt, /npm test/);
});

test('prompt 不列举具体场景清单，避免把判据框死', () => {
  const prompt = reviewPrompt({ request: 'x', claim: 'y', evidence: 'z' });
  // May give examples, must not become a closed list.
  assert.match(prompt, /码、一篇文章、一张图、一份表|代码、一篇文章、一张图/);
  // Key: explicitly says criteria are type-independent.
  assert.match(prompt, /判据与任务类型无关/);
});
