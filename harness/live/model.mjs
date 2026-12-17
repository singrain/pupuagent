import { randomUUID } from 'node:crypto';
import { opencodeSessionHeaders } from '../agent/pi-engine.mjs';

/// Thinking-off parameters by vendor. A plain streaming chat model is all Live
/// Standard needs; DeepSeek's official API turns thinking on by default and
/// would delay the first command past the budget.
export function thinkingOffParams(config) {
  const host = hostOf(config?.baseUrl);
  const model = String(config?.model || '').toLowerCase();
  const provider = String(config?.provider || '').toLowerCase();
  // DeepSeek official API (and gateways that mirror its payload).
  if (host.endsWith('deepseek.com') || provider === 'deepseek' || model.startsWith('deepseek')) {
    // Thinking is on by default for DeepSeek models; on gateways like OpenCode it
    // burned the whole token budget and delayed the first command by seconds.
    return { thinking: { type: 'disabled' } };
  }
  // DashScope / Qwen compatible endpoints read enable_thinking.
  if (host.includes('dashscope') || host.includes('aliyuncs') || model.startsWith('qwen')) return { enable_thinking: false };
  return {};
}

function hostOf(url) {
  try { return new URL(String(url || '')).hostname.toLowerCase(); } catch { return ''; }
}

/// Live model override: when the user picked a dedicated Live model, prefer it.
/// Shape matches store.config (provider/model/baseUrl/api + limits); the key for
/// its service account is resolved by the caller.
export function liveModelConfig(storeConfig, liveConfig) {
  if (!liveConfig || typeof liveConfig !== 'object') return storeConfig;
  const model = String(liveConfig.model || '').trim();
  if (!model) return storeConfig;
  return {
    ...storeConfig,
    provider: String(liveConfig.provider || storeConfig?.provider || 'pupu-custom'),
    model,
    ...(liveConfig.baseUrl ? { baseUrl: String(liveConfig.baseUrl).replace(/\/+$/, '') } : {}),
    ...(liveConfig.api ? { api: String(liveConfig.api) } : {}),
  };
}

/// Stream one Live planner turn through the existing Pi runtime.
///
/// Returns { text, stopReason, errorMessage, model, usage, firstTokenMs, durationMs }.
/// Deltas are delivered through onDelta as they arrive; reasoning deltas are
/// counted separately and never mixed into the command text.
export async function streamLive(engine, config, key, request, options = {}) {
  const {
    systemPrompt = '', messages = [], images = [], signal,
    maxTokens = 600, temperature = 0.2, onDelta, onThinking, providerName = 'pupu-live',
  } = request;
  const started = Date.now();
  let firstTokenMs = null;
  const model = await engine.model(config, key, providerName);
  const lookup = { provider: config?.provider || model.provider, baseUrl: config?.baseUrl || model.baseUrl };
  const sessionId = randomUUID();

  const transcript = messages.map(message => ({ ...message }));
  if (images.length) {
    // The newest screen belongs with the newest user message.
    let last = transcript.length - 1;
    while (last >= 0 && transcript[last].role !== 'user') last -= 1;
    if (last < 0) {
      transcript.push({ role: 'user', content: [] });
      last = transcript.length - 1;
    }
    const existing = transcript[last].content;
    const blocks = Array.isArray(existing)
      ? existing.slice()
      : (typeof existing === 'string' && existing ? [{ type: 'text', text: existing }] : []);
    for (const image of images) blocks.push({ type: 'image', data: image.data, mimeType: image.mimeType || 'image/png' });
    transcript[last] = { ...transcript[last], content: blocks };
  }

  const stream = engine.runtime.streamSimple(model, { systemPrompt, messages: transcript }, {
    signal,
    maxTokens,
    temperature,
    samplingParams: thinkingOffParams(config),
    transformHeaders: headers => opencodeSessionHeaders(lookup, sessionId, headers),
  });

  let text = '';
  let stopReason = 'stop';
  let errorMessage = '';
  let usage = null;
  try {
    for await (const event of stream) {
      if (event.type === 'text_delta' && event.delta) {
        if (firstTokenMs === null) firstTokenMs = Date.now() - started;
        text += event.delta;
        onDelta?.(event.delta);
      } else if (event.type === 'thinking_delta' && event.delta) {
        onThinking?.(event.delta);
      } else if (event.type === 'done' && event.message) {
        stopReason = event.message.stopReason || stopReason;
        errorMessage = event.message.errorMessage || errorMessage;
        usage = event.message.usage || usage;
      } else if (event.type === 'error') {
        stopReason = event.reason || 'error';
        errorMessage = event.error?.errorMessage || event.error?.stopReason || '';
        usage = event.error?.usage || usage;
      }
    }
  } catch (error) {
    if (signal?.aborted) {
      stopReason = 'aborted';
    } else {
      stopReason = 'error';
      errorMessage = error?.message || String(error);
    }
  }
  return { text, stopReason, errorMessage, usage, firstTokenMs, durationMs: Date.now() - started, model };
}
