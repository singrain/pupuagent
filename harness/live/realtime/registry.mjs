import { OpenAIRealtimeProvider } from './openai.mjs';
import { GeminiLiveProvider } from './gemini.mjs';
import { QwenRealtimeProvider } from './qwen.mjs';

const PROVIDERS = [OpenAIRealtimeProvider, GeminiLiveProvider, QwenRealtimeProvider];
const BY_ID = new Map(PROVIDERS.map(provider => [provider.id, provider]));

/// Decide whether a chat model config speaks a native realtime protocol.
///
/// Explicit `api`/`realtimeProvider` wins; otherwise recognize common model
/// names and endpoint hosts so users can reuse existing provider profiles.
export function resolveRealtimeProvider(config) {
  if (!config || typeof config !== 'object') return null;
  const explicit = String(config.realtimeProvider || '').trim().toLowerCase();
  if (explicit) return BY_ID.get(explicit) || null;
  const api = String(config.api || '').trim().toLowerCase();
  if (/openai.*realtime|realtime.*openai/.test(api)) return OpenAIRealtimeProvider;
  if (/gemini.*live|live.*gemini/.test(api)) return GeminiLiveProvider;
  if (/qwen.*realtime|realtime.*qwen|omni.*realtime/.test(api)) return QwenRealtimeProvider;
  const model = String(config.model || '').trim().toLowerCase();
  const host = hostOf(config.baseUrl);
  if (/^(?:gpt-)?realtime(?:-|$)|^gpt-live(?:-|$)/.test(model)) return OpenAIRealtimeProvider;
  if (/^gemini.*live(?:-|$)/.test(model)) return GeminiLiveProvider;
  if (/^qwen.*(?:omni|audio).*realtime|^qwen.*realtime/.test(model)) return QwenRealtimeProvider;
  if (host === 'api.openai.com' && /realtime|live/.test(model)) return OpenAIRealtimeProvider;
  if (host.includes('generativelanguage.googleapis.com') && /live/.test(model)) return GeminiLiveProvider;
  if ((host.includes('dashscope') || host.includes('qwencloudapi.com') || host.includes('aliyuncs.com')) && /realtime/.test(model)) return QwenRealtimeProvider;
  return null;
}

export function realtimeProviderInfo(config) {
  const Provider = resolveRealtimeProvider(config);
  if (!Provider) return null;
  return {
    id: Provider.id,
    label: Provider.label,
    capabilities: Provider.capabilities,
  };
}

export function createRealtimeProvider(config, key, options = {}) {
  const Provider = resolveRealtimeProvider(config);
  if (!Provider) throw new Error('REALTIME_PROVIDER_NOT_SUPPORTED');
  if (!key) throw new Error('REALTIME_KEY_MISSING');
  return new Provider({ ...options, config, key });
}

function hostOf(url) {
  try { return new URL(String(url || '')).hostname.toLowerCase(); } catch { return ''; }
}
