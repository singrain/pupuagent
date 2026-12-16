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
  // Old name of the same model: official API says deepseek-flash, opencode says
  // deepseek-v4.1-flash. After setting capacity once, a new address with the old name
  // must not fall back to 32K as unknown.
  'deepseek-flash': { contextWindow: 1_000_000, maxTokens: 16384, modelMaxOutput: 384000 },
  // Zhipu GLM-5.3: 1M context, 128K max output (official: 1,048,576). An unknown name
  // falls back to 32K — long chats then overflow. 5.2 shares the spec.
  'glm-5.3': { contextWindow: 1_000_000, maxTokens: 16384, modelMaxOutput: 131_072 },
  'glm-5.2': { contextWindow: 1_000_000, maxTokens: 16384, modelMaxOutput: 131_072 },
  // Gemini 4 Argon (2026-10, not in the catalog yet): 1,048,576 context, 65,536 max output.
  'gemini-4-argon': { contextWindow: 1_048_576, maxTokens: 65536, modelMaxOutput: 65536 },
};
// Unknown models use this.
//
// Was 32000: too conservative in the wrong direction. Underestimating rejects a session
// that could fit (conversation too long) with no hint. Overestimating at worst compacts
// late and errors at the real limit.
//
// Claude Code does the same (context assumed to be 1m tokens): both overestimate,
// because cannot-chat is worse than late compaction.
//
// A much smaller real window can be set in the model config; that wins.
// Unknown models use this.
//
// Both numbers matter. Was contextWindow 32000, maxTokens 4096: long chats overflow and
// 4k output cuts off a long file — same user-facing message, different cause.
//
// Now both overestimate (same reason): 4k tokens is not enough for code, pages or long docs.
//
// A much smaller real window can be set in the model config; that wins.
const CONSERVATIVE_LIMITS = { contextWindow: 1000000, maxTokens: 16384 };

// Same model in different spellings must get the same capacity. Users type provider
// prefixes, different case, or dashes for dots; exact matching treats those as unknown
// and falls to 32K — long chats overflow and compaction leaves 6400 tokens.
const normalizeModelName = id => {
  if (typeof id !== 'string') return '';
  let name = id.trim().toLowerCase();
  // Drop the provider prefix: the part after `/` is the model.
  const slash = name.lastIndexOf('/');
  if (slash >= 0) name = name.slice(slash + 1);
  // Dots, underscores and dashes are separators so `4.1` and `4-1` match.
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

/// Pick the real capacity for this name from the SDK's model catalog.
///
/// One name may appear under several providers; capacity is the model's own property,
/// so take the largest — don't treat a long chat as over-window because a relay wrote less.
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
  // Declared capacity from the SDK catalog ([known]) wins over the hand-written table:
  // the table knows only a few names, the catalog all providers and versions.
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
