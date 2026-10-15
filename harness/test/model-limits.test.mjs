import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customModelLimits, compactionBudget } from '../model-limits.mjs';

test('provider-specific 1M capacity is not inferred for unrelated compatible endpoints', () => {
  for (const baseUrl of ['https://opencode.ai/inference/go/v1', 'https://opencode.ai/zen/go/v1']) {
    const model = customModelLimits({ baseUrl, model: 'deepseek-v4.1-flash' });
    assert.equal(model.contextWindow, 1_000_000);
    assert.equal(model.maxTokens, 16384);
    const budget = compactionBudget(model);
    assert.equal(model.contextWindow - budget.reserveTokens, 900000);
    assert.equal(budget.keepRecentTokens, 100000);
  }
  for (const baseUrl of ['https://other.example/v1', 'https://opencode.ai.evil.example/v1', 'http://opencode.ai/zen/go/v1']) {
    assert.equal(customModelLimits({ baseUrl, model: 'deepseek-v4.1-flash' }).contextWindow, 32000);
  }
  const budget = compactionBudget({ contextWindow: 32000, maxTokens: 4096 });
  assert.equal(budget.reserveTokens, 8000);
  assert.equal(budget.keepRecentTokens, 6400);
});
