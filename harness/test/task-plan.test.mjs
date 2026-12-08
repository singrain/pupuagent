import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_STEPS, completedCount, nextStep, normalizePlan, openSteps, parsePlan, planDigest, stuckOnUser,
} from '../agent/task-plan.mjs';

const plan = (...items) => normalizePlan({ plan: items.map(([step, status]) => ({ step, status })) }).plan;

test('a plan must say something and only one step can be in progress', () => {
  assert.match(normalizePlan({ plan: [] }).error, /EMPTY_PLAN/);
  assert.match(normalizePlan({}).error, /EMPTY_PLAN/);
  assert.match(normalizePlan({ plan: [{ step: '  ', status: 'pending' }] }).error, /EMPTY_STEP/);
  assert.match(normalizePlan({ plan: [{ step: 'a', status: 'doing' }] }).error, /BAD_STATUS/);
  assert.match(normalizePlan({ plan: [{ step: 'a', status: 'in_progress' }, { step: 'b', status: 'in_progress' }] }).error, /MULTIPLE_IN_PROGRESS/);
  assert.match(normalizePlan({ plan: Array.from({ length: MAX_STEPS + 1 }, () => ({ step: 'x', status: 'pending' })) }).error, /TOO_MANY_STEPS/);
});

test('the plan knows what is left, what is done and what is waiting on the user', () => {
  const items = plan(['修 NPE', 'completed'], ['统一空值语义', 'in_progress'], ['迁移 profile', 'pending'], ['Play 后台 SKU', 'blocked']);
  assert.equal(openSteps(items).length, 2);
  assert.equal(completedCount(items), 1);
  assert.equal(nextStep(items), '统一空值语义');
  assert.equal(stuckOnUser(items), false, '还有能做的活，就不算被用户卡住');
  const stuck = plan(['Play 后台 SKU', 'blocked'], ['真机验证', 'blocked']);
  assert.equal(stuckOnUser(stuck), true);
  assert.equal(stuckOnUser(plan(['a', 'completed'])), false, '全做完不是被卡住');
});

test('the digest tells the model how many steps are left instead of trusting its memory', () => {
  const items = plan(['一条', 'completed'], ['二条', 'pending'], ['三条', 'blocked']);
  const text = planDigest(items);
  assert.match(text, /1\/3 已完成/);
  assert.match(text, /1 条在等用户/);
  assert.match(text, /还剩 1 条没做/);
  assert.match(text, /2\. \[ \] 二条/);
  assert.equal(planDigest(null), '');
});

test('a corrupted plan file is treated as no plan, not as a crash', () => {
  assert.equal(parsePlan('{'), null);
  assert.equal(parsePlan('[]'), null);
  assert.equal(parsePlan(JSON.stringify({ plan: [] })), null);
  assert.equal(parsePlan(JSON.stringify({ plan: [{ step: '好的', status: 'pending' }] })).items[0].step, '好的');
});
