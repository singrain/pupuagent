import assert from 'node:assert/strict';
import test from 'node:test';
import {
  THINK_DRAFT_PROMPT,
  THINK_FINAL_PROMPT,
  THINK_ROUNDS,
  draftContextFor,
  draftTools,
  runDrafts,
  thinkRoundsOf,
  turnPrompt,
} from '../pi-engine.mjs';

// 「三思」不是提示词特产：这句话真的会跑三遍，前两遍只给读工具。
// 这里守住两件最容易悄悄退化的东西：轮数上限，和草稿轮的手。
test('三思只认二到三轮，计划模式永远只跑一轮', () => {
  assert.equal(THINK_ROUNDS, 3);
  assert.equal(thinkRoundsOf({}), 1);
  assert.equal(thinkRoundsOf({ thinkRounds: 1 }), 1);
  assert.equal(thinkRoundsOf({ thinkRounds: 2 }), 2);
  assert.equal(thinkRoundsOf({ thinkRounds: 3 }), 3);
  // 跑十轮只是贵，不是更想得清楚。
  assert.equal(thinkRoundsOf({ thinkRounds: 9 }), 3);
  // 计划是「只看不动手」，三思是「想三遍再动手」，叠起来语义就糊了：计划优先。
  assert.equal(thinkRoundsOf({ plan: true, thinkRounds: 3 }), 1);
  // 小数、负数、非数字都不算数。
  assert.equal(thinkRoundsOf({ thinkRounds: 2.5 }), 1);
  assert.equal(thinkRoundsOf({ thinkRounds: -3 }), 1);
  assert.equal(thinkRoundsOf({ thinkRounds: 'many' }), 1);
});

test('草稿轮只拿到能看能问的那几个工具', () => {
  const toolkit = [
    { name: 'file_read' }, { name: 'file_ls' }, { name: 'file_search' },
    { name: 'file_write' }, { name: 'file_edit' }, { name: 'file_move' },
    { name: 'run_command' }, { name: 'desktop_call' }, { name: 'codex_task' },
    { name: 'schedule_task' }, { name: 'delegate_project' }, { name: 'remember_fact' },
    { name: 'web_search' }, { name: 'ask_choice' }, { name: 'report_task_state' },
  ];
  const kept = draftTools(toolkit).map(tool => tool.name);
  assert.ok(kept.includes('file_read'));
  // 想三遍不该把写操作做三遍：一个会留下痕迹的工具都不许进草稿轮。
  for (const forbidden of ['file_write', 'file_edit', 'file_move', 'run_command', 'desktop_call', 'codex_task', 'schedule_task', 'delegate_project', 'remember_fact']) {
    assert.ok(!kept.includes(forbidden), `${forbidden} must not reach a draft round`);
  }
});

test('真跑两轮草稿，第三轮才是回答', async () => {
  const seen = [];
  const steps = [];
  const drafts = await runDrafts({
    rounds: 3,
    onRound: step => steps.push(`${step.phase}${step.round}`),
    draft: async ({ round, drafts }) => {
      seen.push(round);
      // 第二轮必须看得到第一轮的草稿，否则「想三遍」只是把同一句话重复三遍。
      assert.equal(drafts.length, round - 1);
      return `草稿${round}`;
    },
  });
  assert.deepEqual(seen, [1, 2]);
  assert.deepEqual(drafts, ['草稿1', '草稿2']);
  assert.deepEqual(steps, ['running1', 'done1', 'running2', 'done2']);
});

test('一轮草稿出错不拖垮整句，用户叫停则安静收场', async () => {
  const notices = [];
  const drafts = await runDrafts({
    rounds: 3,
    onNotice: text => notices.push(text),
    draft: async ({ round }) => {
      if (round === 1) throw new Error('读不到文件');
      return '第二轮的草稿';
    },
  });
  assert.deepEqual(drafts, ['第二轮的草稿']);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /第 1 轮/);
  assert.match(notices[0], /读不到文件/);

  const stoppedNotices = [];
  const after = await runDrafts({
    rounds: 3,
    stopped: () => true,
    onNotice: text => stoppedNotices.push(text),
    draft: async () => {
      throw new Error('停了');
    },
  });
  assert.deepEqual(after, []);
  // 用户自己按的停，不是故障，不该再报一条「失败」。
  assert.deepEqual(stoppedNotices, []);
});

test('草稿只进临时上下文，绝不进用户消息', () => {
  const drafts = draftContextFor(['草稿一', '草稿二']);
  assert.equal(drafts.length, 1);
  // 必须是 assistant，不能是 user：草稿一旦被当成用户说的话，下一轮就会重读它。
  assert.equal(drafts[0].role, 'assistant');
  assert.match(drafts[0].content, /草稿一/);
  assert.match(drafts[0].content, /用户看不到/);

  // 发出去的那条消息只有用户原话：气泡里不能出现草稿，历史里也不能。
  const prompt = turnPrompt({ message: '1+1 等于几', inlined: [{ text: '附件说明' }], turnContext: 'CTX' });
  assert.equal(prompt.includes('草稿'), false);
  assert.match(prompt, /1\+1 等于几/);
  assert.match(prompt, /CTX/);
  assert.deepEqual(draftContextFor([]), []);
  assert.deepEqual(draftContextFor(), []);
});

test('草稿轮说清楚自己看不到，定稿轮说清楚不许提过程', () => {
  const first = THINK_DRAFT_PROMPT(1, 3);
  assert.match(first, /第 1 轮/);
  assert.match(first, /1 轮/);
  assert.match(first, /看不到/);
  assert.match(first, /只有读工具/);
  assert.match(THINK_DRAFT_PROMPT(2, 3), /第 2 轮/);
  // 用户不该在回答里看到「我想了三遍」这种过程话术。
  assert.match(THINK_FINAL_PROMPT, /最后一轮/);
  assert.match(THINK_FINAL_PROMPT, /不要说/);
  assert.match(THINK_FINAL_PROMPT, /草稿/);
});
