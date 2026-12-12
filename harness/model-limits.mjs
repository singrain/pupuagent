// Bundled provider-specific metadata, checked 2026-10-15. No runtime catalog service.
// https://github.com/anomalyco/models.dev/blob/dev/providers/opencode-go/models/deepseek-v4.1-flash.toml
// https://github.com/anomalyco/models.dev/blob/dev/models/deepseek/deepseek-v4.1-flash.toml
const positiveInt = value => Number.isInteger(value) && value > 0 ? value : null;

// A user may declare the capacity of an endpoint no bundled catalog covers.
// Declared numbers are sanity checked before they are allowed to win.
export function declaredModelLimits(config) {
  const contextWindow = positiveInt(config?.contextWindow);
  const maxTokens = positiveInt(config?.maxTokens);
  return {
    contextWindow: contextWindow && contextWindow >= 1024 ? contextWindow : null,
    maxTokens: maxTokens && maxTokens >= 256 && (!contextWindow || maxTokens <= contextWindow) ? maxTokens : null,
    modelMaxOutput: positiveInt(config?.modelMaxOutput),
  };
}

// Capacity that belongs to a model, not to the hostname that happens to serve it.
// A gateway or relay passes these requests to the same model, so recognizing only
// two provider domains made every other endpoint look like a 32K model: summaries
// then overflowed the window they were computed for and compaction failed for good.
// Matching the model name keeps the real capacity; unknown names stay conservative.
const KNOWN_MODELS = {
  'deepseek-v4.1-flash': { contextWindow: 1_000_000, maxTokens: 16384, modelMaxOutput: 384000 },
  // 同一个模型的旧称。官方接口一直叫 deepseek-flash，换到 opencode 那边叫
  // deepseek-v4.1-flash。设过一次容量后接着改地址，名字往往还是原来的，这时也
  // 不能当陌生模型退回 32K。
  'deepseek-flash': { contextWindow: 1_000_000, maxTokens: 16384, modelMaxOutput: 384000 },
  // 智谱 GLM-5.3：1M 上下文，单次最多 128K 输出。官方文档写的是 1,048,576。
  // 认不出名字就退回 32K——那是长对话一进去就超窗、模型只能反复说“这轮还没
  // 做完”的原因。5.2 与它同基座、同规格，一并认。
  'glm-5.3': { contextWindow: 1_000_000, maxTokens: 16384, modelMaxOutput: 131_072 },
  'glm-5.2': { contextWindow: 1_000_000, maxTokens: 16384, modelMaxOutput: 131_072 },
  // Gemini 4 Argon（2026-10 上线，目录里还没有这个名）：上下文 1,048,576，单次输
  // 出封顶 65,536。认不出就是 32K，长会话一进去就超窗。
  'gemini-4-argon': { contextWindow: 1_048_576, maxTokens: 65536, modelMaxOutput: 65536 },
};
// 不认识的模型按这个算。
//
// 以前是 32000，很保守。但保守的方向错了：估小了，一个明明能聊的会话会被判定
// 装不下，压缩也装不下，直接报「对话太长」——用户完全不知道是模型窗口的问题，
// 只看到聊不了。估大了，最坏是压缩晚一点、到真超限时报错，那还能换模型或者
// 手动改窗口。
//
// Claude Code 也是这么做的：不认识的模型 ID 它直接警告「context assumed to be
// 1m tokens」。两边都往大估，因为「聊不了」比「晚一点压缩」难处理得多。
//
// 真正的窗口比这个小很多时，用户可以在模型配置里自己写；那条路径优先。
// 不认识的模型按这个算。
//
// 两个数字得一起看。以前 contextWindow 是 32000、maxTokens 是 4096：窗口小，聊长了
// 就装不下；输出上限也只有四千，写个稍长的文件就能把一轮回答撞断。两件事不一样，
// 但报给用户的是同一句话，所以看上去像是“对话太长”，实际上后半句才是主因。
//
// 现在都往大估，理由和 Claude Code 一样：估小会让本来能干的活直接被拒，估大
// 最坏是压缩晚一点。maxTokens 跟 contextWindow 走同一个逻辑——写代码、写页面、
// 写长文档，四千个 token 根本不够用。
//
// 真窗口比这个小得多时，用户可以在模型配置里自己写；那条路径优先。
const CONSERVATIVE_LIMITS = { contextWindow: 1000000, maxTokens: 16384 };

// 同一个模型换一种写法就不该换一套容量。用户填的是一个自由文本框，实际见到的
// 写法有 `deepseek/deepseek-v4.1-flash`（带服务商前缀）、`DeepSeek-V4.1-Flash`
// （大小写不一样）、`deepseek-v4-1-flash`（点写成横线）。精确匹配会把这些全当
// 陌生模型，退到 32K——于是长会话一进去就超窗，压缩又只留 6400 token，装不下
// 当前这轮的工具结果，就报「这轮没处理完」。
const normalizeModelName = id => {
  if (typeof id !== 'string') return '';
  let name = id.trim().toLowerCase();
  // 去掉服务商前缀：`deepseek/deepseek-v4.1-flash` 后面那截才是模型本身。
  const slash = name.lastIndexOf('/');
  if (slash >= 0) name = name.slice(slash + 1);
  // 点、下划线、横线都当分隔符，`4.1` 和 `4-1` 归一。
  return name.replace(/[._]/g, '-');
};
const lookupKnownModel = id => {
  const name = normalizeModelName(id);
  if (!name) return null;
  for (const [key, limits] of Object.entries(KNOWN_MODELS)) {
    if (normalizeModelName(key) === name) return limits;
  }
  return null;
};

/// 从 SDK 自带的模型目录里挑出这个名字的真实容量。
///
/// 同一个名字可能挂在好几个服务商下（官方、网关、中转）。容量是模型自己的属性，
/// 服务商能给的只会少不会多，所以取最大的那一份：不想因为某个中转写小了，就把
/// 长会话当成超窗。
export function catalogModelLimits(models, id) {
  const name = normalizeModelName(id);
  if (!name || !Array.isArray(models)) return null;
  let best = null;
  for (const model of models) {
    if (!model) continue;
    if (model.type !== undefined && model.type !== 'chat') continue;
    if (normalizeModelName(model.id) !== name) continue;
    if (!Number.isFinite(model.contextWindow) || model.contextWindow < 1024) continue;
    if (!best || model.contextWindow > best.contextWindow) best = model;
  }
  if (!best) return null;
  return { contextWindow: best.contextWindow, maxTokens: best.maxTokens,
    ...(best.modelMaxOutput ? { modelMaxOutput: best.modelMaxOutput } : {}) };
}

export function customModelLimits(config, known) {
  config = config || {};
  let url;
  try { url = new URL(config.baseUrl); } catch { /* Unknown endpoint uses conservative limits. */ }
  const openCode = url?.hostname === 'opencode.ai' &&
    /^\/(?:inference|zen)\/(?:go\/)?v1\/?$/.test(url.pathname);
  const deepSeek = url?.hostname === 'api.deepseek.com';
  const providerCatalog = url?.protocol === 'https:' &&
      (openCode && normalizeModelName(config.model) === 'deepseek-v4-1-flash' ||
       deepSeek && ['deepseek-flash', 'deepseek-v4-1-flash'].includes(normalizeModelName(config.model)))
    ? { ...KNOWN_MODELS['deepseek-v4.1-flash'], source: 'bundled-provider-catalog' }
    : null;
  const modelCatalog = lookupKnownModel(config.model)
    ? { ...lookupKnownModel(config.model), source: 'bundled-model-catalog' }
    : null;
  // 模型自己声明的容量（[known]，从 SDK 自带目录里查）优先于手写的表：
  // 表只认得我们亲自加进去的几个名字，目录认得所有服务商、所有型号，而且跟着
  // 依赖升级。两处都不是猜，但目录比表能跟得上。
  const sdkCatalog = known && known.contextWindow
    ? { contextWindow: known.contextWindow,
        maxTokens: known.maxTokens && known.maxTokens <= known.contextWindow ? known.maxTokens : known.contextWindow,
        ...(known.modelMaxOutput ? { modelMaxOutput: known.modelMaxOutput } : {}),
        source: 'sdk-model-catalog' }
    : null;
  const catalog = providerCatalog ?? sdkCatalog ?? modelCatalog ?? { ...CONSERVATIVE_LIMITS, source: 'conservative-fallback' };
  const declared = declaredModelLimits(config);
  if (!declared.contextWindow && !declared.maxTokens) return catalog;
  const contextWindow = declared.contextWindow || catalog.contextWindow;
  const modelMaxOutput = declared.modelMaxOutput || catalog.modelMaxOutput;
  return { contextWindow,
    maxTokens: Math.min(declared.maxTokens || catalog.maxTokens, contextWindow),
    ...(modelMaxOutput ? { modelMaxOutput } : {}),
    source: catalog.source === 'conservative-fallback' ? 'user-declared' : `${catalog.source}+user-declared` };
}

// Hard model capacity and working-context size are separate budgets.
// Pi's own docs use reserveTokens 400000 for a 1M model, i.e. compaction around 600000
// tokens. Holding at 150000 meant one large file pushed the session into summarization
// immediately, and the summary then dropped the file body the user was still editing.
export const COMPACTION_TRIGGER_TOKENS = 600000;
export const COMPACTION_RECENT_TOKENS = 80000;
export function compactionBudget(model) {
  const context = model.contextWindow;
  const responseReserve = Math.min(Math.floor(context / 4), Math.max(8192,
    Math.min(128000, Math.ceil(context / 10)), model.maxTokens + 4096));
  const trigger = Math.min(COMPACTION_TRIGGER_TOKENS, context - responseReserve);
  return { enabled: true,
    reserveTokens: context - trigger,
    keepRecentTokens: Math.min(COMPACTION_RECENT_TOKENS, Math.floor(context / 5), Math.floor(trigger / 2)),
  };
}
