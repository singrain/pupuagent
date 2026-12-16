import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogModelLimits, customModelLimits, compactionBudget } from '../model-limits.mjs';

test('a known model keeps its capacity behind any relay hostname', () => {
  for (const baseUrl of ['https://opencode.ai/inference/go/v1', 'https://opencode.ai/zen/go/v1']) {
    const model = customModelLimits({ baseUrl, model: 'deepseek-v4.1-flash' });
    assert.equal(model.contextWindow, 1_000_000);
    assert.equal(model.maxTokens, 16384);
    assert.equal(model.source, 'bundled-provider-catalog');
    const budget = compactionBudget(model);
    assert.equal(model.contextWindow - budget.reserveTokens, 600000);
    assert.equal(budget.keepRecentTokens, 80000);
  }
  // A gateway or self-hosted relay serves the same model, so the window must not
  // collapse to the conservative fallback just because the hostname is unknown.
  // Recognising only provider domains made compaction request a summary larger
  // than the window it had guessed, and the summary then failed for good.
  for (const baseUrl of [
    'https://relay.example/v1',
    'https://pupu-custom.example/openai/v1',
    'http://127.0.0.1:8787/v1',
    'https://opencode.ai.evil.example/v1',
    'http://opencode.ai/zen/go/v1',
  ]) {
    const model = customModelLimits({ baseUrl, model: 'deepseek-v4.1-flash' });
    assert.equal(model.contextWindow, 1_000_000, baseUrl);
    assert.equal(model.maxTokens, 16384, baseUrl);
    assert.equal(model.source, 'bundled-model-catalog', baseUrl);
    assert.equal(model.contextWindow - compactionBudget(model).reserveTokens, 600000, baseUrl);
  }
});

// Unknown models overestimate, not underestimate.
//
// Underestimating says conversation too long; overestimating at worst compacts late.
// Claude Code assumes 1M for unknown IDs.
test('an unknown model on an unknown endpoint falls back to a generous window', () => {
  for (const model of ['custom-model', 'deepseek-v4.1', undefined]) {
    const limits = customModelLimits({ baseUrl: 'https://relay.example/v1', model });
    assert.equal(limits.contextWindow, 1000000);
    // Output limit must be enough too: 4k tokens cuts off code, pages and long docs.
    assert.equal(limits.maxTokens, 16384);
    assert.equal(limits.source, 'conservative-fallback');
  }
  // Budget scales with window: 1M fits far more history than 32K.
  const generous = compactionBudget({ contextWindow: 1000000, maxTokens: 16384 });
  const tight = compactionBudget({ contextWindow: 32000, maxTokens: 4096 });
  assert.ok(generous.reserveTokens > tight.reserveTokens,
    '窗口大了，留给历史的预算也该跟着大');
});

test('a known model is recognised however its name is spelled', () => {
  // Users type free text: deepseek/xxx, DeepSeek-Xxx, 4-1 should all get real capacity.
  // Unrecognised falls to 32K and long chats overflow.
  for (const model of [
    'deepseek-v4.1-flash',
    'deepseek/deepseek-v4.1-flash',
    'opencode/deepseek-v4.1-flash',
    'DeepSeek-V4.1-Flash',
    'deepseek-v4-1-flash',
    'deepseek_v4_1_flash',
    '  deepseek-v4.1-flash  ',
  ]) {
    const limits = customModelLimits({ baseUrl: 'https://relay.example/v1', model });
    assert.equal(limits.contextWindow, 1_000_000, model);
    assert.equal(limits.maxTokens, 16384, model);
  }
});

test('normalising the name does not make unknown models look known', () => {
  // Normalisation must be narrow: deepseek-v4.1 and deepseek-v4.1-pro are not flash.
  for (const model of [
    'deepseek-v4.1',
    'deepseek-v4.1-pro',
    'deepseek-v5-flash',
    'claude/deepseek-v4.1-flash-32k',
  ]) {
    const limits = customModelLimits({ baseUrl: 'https://relay.example/v1', model });
    // This checks don't mistake the model, not the fallback size.
    assert.equal(limits.source, 'conservative-fallback', model);
    assert.notEqual(limits.contextWindow, 1048576, model);
  }
});

test('the old name for the same model keeps its capacity on any endpoint', () => {
  // deepseek-flash is the official name, deepseek-v4.1-flash the opencode name.
  // Renaming the endpoint keeps the old name; don't fall to 32K.
  for (const baseUrl of [
    'https://opencode.ai/zen/go/v1',
    'https://opencode.ai/inference/go/v1',
    'https://api.deepseek.com',
    'https://relay.example/v1',
  ]) {
    for (const model of ['deepseek-flash', 'deepseek-v4.1-flash']) {
      const limits = customModelLimits({ baseUrl, model });
      assert.equal(limits.contextWindow, 1_000_000, `${baseUrl} ${model}`);
    }
  }
});

test('a declared capacity outranks the bundled catalog', () => {
  const declared = customModelLimits({
    baseUrl: 'https://relay.example/v1', model: 'deepseek-v4.1-flash', contextWindow: 200000, maxTokens: 8192 });
  assert.equal(declared.contextWindow, 200000);
  assert.equal(declared.maxTokens, 8192);
  assert.match(declared.source, /bundled-model-catalog\+user-declared/);
  const conservative = customModelLimits({
    baseUrl: 'https://relay.example/v1', model: 'custom-model', contextWindow: 64000 });
  assert.equal(conservative.contextWindow, 64000);
  assert.equal(conservative.source, 'user-declared');
});

test('a GLM model gets its real 1M window instead of the 32K fallback', () => {
  // Unknown falls back to 32K: long chats overflow immediately.
  for (const model of ['glm-5.3', 'GLM-5.3', 'zai-org/GLM-5.3', 'glm-5-3']) {
    const limits = customModelLimits({ baseUrl: 'https://relay.example/v1', model });
    assert.equal(limits.contextWindow, 1000000, model);
    assert.equal(limits.modelMaxOutput, 131072, model);
    assert.equal(limits.source, 'bundled-model-catalog', model);
  }
  const budget = compactionBudget(customModelLimits({
    baseUrl: 'https://relay.example/v1', model: 'GLM-5.3' }));
  assert.equal(budget.keepRecentTokens, 80000, 'a 1M window must not be squeezed into 6K');
  assert.ok(budget.reserveTokens >= 400000);
});

test('a model the SDK catalog knows brings its own capacity to a custom endpoint', () => {
  // Custom endpoints give only a name; previously the 32K table made 1M models
  // overflow.
  const catalog = [
    // The same name may appear under a relay that wrote a smaller number, even first: don't trust it.
    { id: 'glm-5.3', type: 'chat', contextWindow: 200000, maxTokens: 64000 },
    { id: 'glm-5.3', type: 'chat', contextWindow: 1000000, maxTokens: 131072 },
    { id: 'glm-5.3', type: 'chat', contextWindow: 4096, maxTokens: 1024 },
  ];
  const known = catalogModelLimits(catalog, 'zai-org/GLM-5.3');
  assert.equal(known.contextWindow, 1000000);
  const limits = customModelLimits({ baseUrl: 'https://relay.example/v1', model: 'GLM-5.3' }, known);
  assert.equal(limits.contextWindow, 1000000);
  assert.equal(limits.source, 'sdk-model-catalog');
});

test('the catalog covers names the hand-written table never heard of', () => {
  const known = catalogModelLimits(
    [{ id: 'brand-new-model', type: 'chat', contextWindow: 262144, maxTokens: 32768 }],
    'brand-new-model');
  const limits = customModelLimits({ baseUrl: 'https://relay.example/v1', model: 'brand-new-model' }, known);
  assert.equal(limits.contextWindow, 262144);
  assert.equal(limits.maxTokens, 32768);
});

test('a declared capacity still outranks the catalog', () => {
  const known = catalogModelLimits([{ id: 'glm-5.3', type: 'chat', contextWindow: 1000000, maxTokens: 131072 }], 'glm-5.3');
  const limits = customModelLimits({ baseUrl: 'https://relay.example/v1', model: 'glm-5.3', contextWindow: 256000 }, known);
  assert.equal(limits.contextWindow, 256000);
});

test('a model nobody knows gets the generous default, not a tiny one', () => {
  const limits = customModelLimits({
    baseUrl: 'https://relay.example/v1', model: 'glm-9.9-mystery' });
  assert.equal(limits.contextWindow, 1000000);
  assert.equal(limits.source, 'conservative-fallback');
});
