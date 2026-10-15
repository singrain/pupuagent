// Bundled provider-specific metadata, checked 2026-10-15. No runtime catalog service.
// https://github.com/anomalyco/models.dev/blob/dev/providers/opencode-go/models/deepseek-v4.1-flash.toml
// https://github.com/anomalyco/models.dev/blob/dev/models/deepseek/deepseek-v4.1-flash.toml
export function customModelLimits(config) {
  let url;
  try { url = new URL(config.baseUrl); } catch { /* Unknown endpoint uses conservative limits. */ }
  const openCode = url?.hostname === 'opencode.ai' &&
    /^\/(?:inference|zen)\/(?:go\/)?v1\/?$/.test(url.pathname);
  const deepSeek = url?.hostname === 'api.deepseek.com';
  if (url?.protocol === 'https:' &&
      (openCode && config.model === 'deepseek-v4.1-flash' ||
       deepSeek && ['deepseek-flash', 'deepseek-v4.1-flash'].includes(config.model))) {
    return { contextWindow: 1_000_000, maxTokens: 16384,
      modelMaxOutput: 384000, source: 'bundled-provider-catalog' };
  }
  return { contextWindow: 32000, maxTokens: 4096, source: 'conservative-fallback' };
}

export function compactionBudget(model) {
  const context = model.contextWindow;
  return { enabled: true,
    reserveTokens: Math.min(Math.floor(context / 4), Math.max(8192,
      Math.min(128000, Math.ceil(context / 10)), model.maxTokens + 4096)),
    keepRecentTokens: Math.min(100000, Math.floor(context / 5)),
  };
}
