import assert from 'node:assert/strict';
import { test } from 'node:test';
import { condenseEvidence, parseVerdict, reviewPrompt, Judge } from '../judge.mjs';

/// 判断者的三件事：证据怎么压、结论怎么读、失败怎么算。
///
/// 这里守的是「判断者不会替执行者背书」——读不懂的回答按未达成算，
/// 判断失败也按未达成算，永远不因为出错而放行。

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
  // 只有 8 条通过记录被保留，不是全部 20 条。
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
  // 必须明确要求挑刺，不是确认。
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
  // 四条通用判据都在，而且没有哪条只对写代码生效。
  assert.match(prompt, /有对应吗/);
  assert.match(prompt, /数得上吗/);
  assert.match(prompt, /都碰到了吗/);
  assert.match(prompt, /结果是真的吗/);
  // 不许写死成某一类活的专用判据。
  assert.doesNotMatch(prompt, /测试通过/);
  assert.doesNotMatch(prompt, /npm test/);
});

test('prompt 不列举具体场景清单，避免把判据框死', () => {
  const prompt = reviewPrompt({ request: 'x', claim: 'y', evidence: 'z' });
  // 可以举例说明"可能是什么"，但不能变成一份"只覆盖这些"的清单。
  assert.match(prompt, /码、一篇文章、一张图、一份表|代码、一篇文章、一张图/);
  // 关键：明确说了判据与类型无关。
  assert.match(prompt, /判据与任务类型无关/);
});
