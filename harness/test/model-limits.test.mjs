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

// 不认识的模型往大估，不是往小估。
//
// 估小：明明能聊的会话被判装不下，压缩也装不下，直接报「对话太长」，用户
// 根本不知道是窗口的问题。估大：最坏是压缩晚一点，到真超限时报错，还能换
// 模型或手动写窗口。Claude Code 对不认识的 ID 也是按 1M 假设。
test('an unknown model on an unknown endpoint falls back to a generous window', () => {
  for (const model of ['custom-model', 'deepseek-v4.1', undefined]) {
    const limits = customModelLimits({ baseUrl: 'https://relay.example/v1', model });
    assert.equal(limits.contextWindow, 1000000);
    // 输出上限也要够：写代码、写页面、写长文档，四千 token 一撞就断。
    // 窗口大而输出小，就会出现“读得进、写不下”——用户看到的报错还归错到长对话上。
    assert.equal(limits.maxTokens, 16384);
    assert.equal(limits.source, 'conservative-fallback');
  }
  // 预算跟着窗口走：1M 的窗口能装下比 32K 多得多的历史。
  const generous = compactionBudget({ contextWindow: 1000000, maxTokens: 16384 });
  const tight = compactionBudget({ contextWindow: 32000, maxTokens: 4096 });
  assert.ok(generous.reserveTokens > tight.reserveTokens,
    '窗口大了，留给历史的预算也该跟着大');
});

test('a known model is recognised however its name is spelled', () => {
  // 用户填的是自由文本。同一模型写成 `deepseek/xxx`、`DeepSeek-Xxx`、`4-1` 都应该
  // 拿到真实容量；认不出来就会退到 32K，长会话直接超窗。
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
  // 归一化要窄：不能把 `deepseek-v4.1`、`deepseek-v4.1-pro` 这种也当成 flash。
  for (const model of [
    'deepseek-v4.1',
    'deepseek-v4.1-pro',
    'deepseek-v5-flash',
    'claude/deepseek-v4.1-flash-32k',
  ]) {
    const limits = customModelLimits({ baseUrl: 'https://relay.example/v1', model });
    // 这条测的是「别认错模型」，不是「退到多大的窗口」——所以断言 source
    // 和「不是 flash 那套数」，窗口具体多大交给上一条管。
    assert.equal(limits.source, 'conservative-fallback', model);
    assert.notEqual(limits.contextWindow, 1048576, model);
  }
});

test('the old name for the same model keeps its capacity on any endpoint', () => {
  // `deepseek-flash` 是官方接口的叫法，`deepseek-v4.1-flash` 是 opencode 的叫法。
  // 改地址时名字往往还是旧的，不能因为换了服务商就当陌生模型退回 32K。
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
  // 认不出来就退回 32K：长会话一进去就超窗，模型只能反复说“这轮还没做完”。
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
  // 自定义地址时手上只有一个名字。以前只能查手写的表，表里没有就按 32K 算，
  // 一个 1M 上下文的模型被当成 32K，长会话一进去就超窗。
  const catalog = [
    // 同一个名字也会挂在写小了的中转下，而且可能排在前面：不能因为它把长会话当成超窗。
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
