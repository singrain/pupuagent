import assert from 'node:assert/strict';
import test from 'node:test';
import {
  THINK_DRAFT_PROMPT,
  THINK_FINAL_PROMPT,
  THINK_ROUNDS,
  draftNote,
  draftTools,
  runDrafts,
  thinkRoundsOf,
  turnPrompt,
} from '../agent/pi-engine.mjs';

// Triple-think is not a prompt gimmick: it really runs three passes, the first two read-only.
// Guards rounds cap and the draft tools.
test('三思只认二到三轮，计划模式永远只跑一轮', () => {
  assert.equal(THINK_ROUNDS, 3);
  assert.equal(thinkRoundsOf({}), 1);
  assert.equal(thinkRoundsOf({ thinkRounds: 1 }), 1);
  assert.equal(thinkRoundsOf({ thinkRounds: 2 }), 2);
  assert.equal(thinkRoundsOf({ thinkRounds: 3 }), 3);
  // Ten rounds is expensive, not wiser.
  assert.equal(thinkRoundsOf({ thinkRounds: 9 }), 3);
  // Plan is look-only, triple-think is think-thrice: plan wins when both set.
  assert.equal(thinkRoundsOf({ plan: true, thinkRounds: 3 }), 1);
  // Decimals, negatives, non-numbers don't count.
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
  // Thinking thrice must not write thrice: no effectful tool may enter draft rounds.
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
      // Round 2 must see round 1's draft, or three passes is just repeating one sentence.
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
  // The user's stop is not a failure; don't report a failure.
  assert.deepEqual(stoppedNotices, []);
});

test('草稿只进系统提示，绝不进用户消息、也不多出一条消息', () => {
  const note = draftNote(['草稿一', '草稿二']);
  assert.match(note, /草稿一/);
  assert.match(note, /用户看不到/);
  // Round numbers must match or round 1 is mislabelled.
  assert.match(note, /第 2 轮草稿/);
  assert.equal(draftNote([]), '');
  assert.equal(draftNote(), '');

  // The sent message is the user's words only: drafts in neither bubble nor history.
  const prompt = turnPrompt({ message: '1+1 等于几', inlined: [{ text: '附件说明' }], turnContext: 'CTX' });
  assert.equal(prompt.includes('草稿'), false);
  assert.match(prompt, /1\+1 等于几/);
  assert.match(prompt, /CTX/);
});

test('草稿轮说清楚自己看不到，定稿轮说清楚不许提过程', () => {
  const first = THINK_DRAFT_PROMPT(1, 3);
  assert.match(first, /第 1 轮/);
  assert.match(first, /1 轮/);
  assert.match(first, /看不到/);
  assert.match(first, /只有读工具/);
  assert.match(THINK_DRAFT_PROMPT(2, 3), /第 2 轮/);
  // The user must not see I thought three times in the answer.
  assert.match(THINK_FINAL_PROMPT, /最后一轮/);
  assert.match(THINK_FINAL_PROMPT, /不要说/);
  assert.match(THINK_FINAL_PROMPT, /草稿/);
});
