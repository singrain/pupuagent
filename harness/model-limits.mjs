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

export function customModelLimits(config) {
  config = config || {};
  let url;
  try { url = new URL(config.baseUrl); } catch { /* Unknown endpoint uses conservative limits. */ }
  const openCode = url?.hostname === 'opencode.ai' &&
    /^\/(?:inference|zen)\/(?:go\/)?v1\/?$/.test(url.pathname);
  const deepSeek = url?.hostname === 'api.deepseek.com';
  const catalog = url?.protocol === 'https:' &&
      (openCode && config.model === 'deepseek-v4.1-flash' ||
       deepSeek && ['deepseek-flash', 'deepseek-v4.1-flash'].includes(config.model))
    ? { contextWindow: 1_000_000, maxTokens: 16384, modelMaxOutput: 384000, source: 'bundled-provider-catalog' }
    : { contextWindow: 32000, maxTokens: 4096, source: 'conservative-fallback' };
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
export const COMPACTION_TRIGGER_TOKENS = 150000;
export const COMPACTION_RECENT_TOKENS = 32000;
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
