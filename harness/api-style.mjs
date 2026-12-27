/// Which API an address speaks.
///
/// Four spellings coexist for one provider: /openai/v1/chat/completions,
/// `/openai/v1/responses`、`/anthropic/v1/messages`、
/// /google/v1beta/models/<model>:generateContent. They look alike, different protocols;
/// a wrong guess returns an unreadable 400. Read the address first; when ambiguous
/// (like /openai/v1, which may be chat or responses) ask.

export const API_STYLES = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Gemini',
};

const trimSlash = path => path.replace(/\/+$/, '');

const rebuild = (url, path) => {
  const base = `${url.protocol}//${url.host}${path}`;
  return base.replace(/\/+$/, '');
};

/// Recognise the API for this address.
///
/// Returns { api, baseUrl }: api may be null (unknown — ask), baseUrl is the root
/// after stripping the endpoint tail (users paste the whole .../chat/completions).
/// What the connection layer wants is the root.
export function apiStyleForUrl(raw) {
  let url;
  try { url = new URL(String(raw)); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  let path = trimSlash(url.pathname);

  const endsWith = suffix => path.toLowerCase().endsWith(suffix);
  if (endsWith('/chat/completions')) {
    return { api: 'openai-completions', baseUrl: rebuild(url, path.slice(0, -'/chat/completions'.length)) };
  }
  if (endsWith('/responses')) {
    return { api: 'openai-responses', baseUrl: rebuild(url, path.slice(0, -'/responses'.length)) };
  }
  if (endsWith('/messages')) {
    return { api: 'anthropic-messages', baseUrl: rebuild(url, path.slice(0, -'/messages'.length)) };
  }
  if (/\/models\/[^/]+:(?:stream)?generatecontent$/i.test(path)) {
    return { api: 'google-generative-ai',
      baseUrl: rebuild(url, path.replace(/\/models\/[^/]+:(?:stream)?generateContent$/i, '')) };
  }

  const lower = path.toLowerCase();
  // Some paste only up to the model name (.../v1beta/models/gemini-4-argon), no method:
  // strip the model name too, or the request becomes .../models/x/models/x:generateContent.
  const googleBase = path.replace(/\/models\/[^/]+$/i, '');
  const googleLower = googleBase.toLowerCase();
  if (url.hostname === 'generativelanguage.googleapis.com' || /\/v1beta\d*$/.test(googleLower) || /\/google(\/|$)/.test(googleLower)) {
    return { api: 'google-generative-ai', baseUrl: rebuild(url, googleBase) };
  }
  if (url.hostname === 'api.anthropic.com' || /\/anthropic(\/|$)/.test(lower)) {
    return { api: 'anthropic-messages', baseUrl: rebuild(url, path) };
  }
  // /openai/v1 allows both; do not guess.
  return { api: null, baseUrl: rebuild(url, path) };
}

/// Recognise the API style from what the user said; null if unknown.
export function apiStyleFromText(text) {
  const said = String(text || '').toLowerCase().trim();
  if (!said) return null;
  if (/默认|openai兼容|chat\s*completions?|聊天补全/.test(said)) return 'openai-completions';
  if (/responses?$|responses\b|响应/.test(said)) return 'openai-responses';
  if (/anthropic|claude|messages/.test(said)) return 'anthropic-messages';
  if (/gemini|google|generative/.test(said)) return 'google-generative-ai';
  // Bare OpenAI last: Responses may also follow it and is picked up above.
  if (/openai/.test(said)) return 'openai-completions';
  return null;
}

const defaults = {
  deepseek: 'https://api.deepseek.com',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
};

// Keep versioned roots for model discovery and keychain identity. The Anthropic
// SDK owns the /v1 prefix for messages, unlike its model-list endpoint.
export function modelEndpoint({ baseUrl, api, provider }, { local = true, legacy = false } = {}) {
  const raw = String(baseUrl || '').trim() || (Object.hasOwn(defaults, provider) ? defaults[provider] : '');
  let url;
  try { url = new URL(raw); } catch { throw Error('PUPU_BASE_URL_INVALID'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (local && loopback && url.protocol === 'http:'))) {
    throw Error('PUPU_BASE_URL_INVALID');
  }
  const style = apiStyleForUrl(raw);
  const host = url.hostname;
  const selected = api || style.api ||
    (host === 'api.anthropic.com' || provider === 'anthropic' ? 'anthropic-messages' :
     host === 'generativelanguage.googleapis.com' || provider === 'google' ? 'google-generative-ai' : 'openai-completions');
  if (!Object.hasOwn(API_STYLES, selected)) throw Error('MODEL_PROTOCOL');
  let root = style.baseUrl;
  if (!legacy && url.pathname === '/' && host !== 'api.deepseek.com') {
    root += selected === 'google-generative-ai' ? '/v1beta' : host === 'openrouter.ai' ? '/api/v1' : '/v1';
  }
  if (selected === 'anthropic-messages' && !/\/v1$/i.test(root)) root += '/v1';
  return { baseUrl: root, api: selected };
}

export function sdkEndpoint(config) {
  // Older forms always wrote the chat default even for a pasted full endpoint.
  const detected = apiStyleForUrl(config.baseUrl);
  const full = detected && detected.baseUrl !== config.baseUrl.replace(/\/+$/, '');
  const endpoint = modelEndpoint({ ...config, api: full ? detected.api : config.api }, { legacy: true });
  if (endpoint.api === 'anthropic-messages') endpoint.baseUrl = endpoint.baseUrl.replace(/\/v1$/i, '');
  return endpoint;
}

// Only stable codes may cross the UI boundary. Upstream errors may echo credentials.
export function modelErrorCode(error) {
  const message = String(error?.message || '');
  const text = String(error?.status || '') + ' ' + message;
  if (/\b(401|403)\b|unauthorized|invalid[_ ]api[_ ]key|authentication/i.test(text)) return 'MODEL_AUTH';
  if (/\b429\b|rate.limit/i.test(text)) return 'MODEL_RATE_LIMIT';
  if (/MODEL_NOT_FOUND|model[_ -]not[_ -]found|unknown model|invalid model|model.{0,100}(not (found|available)|does not exist)/i.test(text)) return 'MODEL_NOT_FOUND';
  if (/\b404\b|ENOTFOUND|ECONN|ETIMEDOUT|timeout|fetch failed|connection error|network error/i.test(text)) return 'MODEL_ADDRESS';
  if (/\b(400|405|415|422)\b|unsupported (api|protocol)|invalid response|unexpected token/i.test(text)) return 'MODEL_PROTOCOL';
  return 'MODEL_CHECK_FAILED';
}
