import assert from 'node:assert/strict';
import test from 'node:test';
import { PLAN_PROMPT, planTools } from '../agent/pi-engine.mjs';

// Plan mode is not a prompt gimmick: the tool table really changes —
// nothing that leaves a trace; only enough to read and ask.
const toolkit = [
  { name: 'file_read' }, { name: 'file_ls' }, { name: 'file_search' },
  { name: 'file_write' }, { name: 'file_edit' }, { name: 'file_move' },
  { name: 'run_command' }, { name: 'desktop_call' }, { name: 'codex_task' },
  { name: 'schedule_task' }, { name: 'delegate_project' }, { name: 'remember_fact' },
  { name: 'web_search' }, { name: 'ask_choice' }, { name: 'report_task_state' },
];
const names = tools => tools.map(tool => tool.name);

test('plan mode keeps only what can look and ask', () => {
  const kept = names(planTools(toolkit, true));
  assert.deepEqual(kept, ['file_read', 'file_ls', 'file_search', 'web_search', 'ask_choice', 'report_task_state']);
  // Anything leaving traces is withheld.
  for (const forbidden of ['file_write', 'file_edit', 'file_move', 'run_command', 'desktop_call', 'codex_task', 'schedule_task', 'delegate_project', 'remember_fact']) {
    assert.ok(!kept.includes(forbidden), `${forbidden} must not survive plan mode`);
  }
});

test('an ordinary turn keeps its full toolkit', () => {
  assert.deepEqual(names(planTools(toolkit, false)), names(toolkit));
  assert.deepEqual(names(planTools(toolkit, undefined)), names(toolkit));
});

test('the plan prompt asks for a plan, not for work', () => {
  assert.match(PLAN_PROMPT, /计划模式/);
  assert.match(PLAN_PROMPT, /不是动手/);
  for (const part of ['目标', '现状', '步骤', '风险']) assert.ok(PLAN_PROMPT.includes(part), `missing ${part}`);
});
