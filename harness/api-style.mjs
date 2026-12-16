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
  if (/\/models\/[^/]+:generatecontent$/i.test(path)) {
    return { api: 'google-generative-ai',
      baseUrl: rebuild(url, path.replace(/\/models\/[^/]+:generateContent$/i, '')) };
  }

  const lower = path.toLowerCase();
  // Some paste only up to the model name (.../v1beta/models/gemini-4-argon), no method:
  // strip the model name too, or the request becomes .../models/x/models/x:generateContent.
  const googleBase = path.replace(/\/models\/[^/]+$/i, '');
  const googleLower = googleBase.toLowerCase();
  if (/\/v1beta\d*$/.test(googleLower) || /\/google(\/|$)/.test(googleLower)) {
    return { api: 'google-generative-ai', baseUrl: rebuild(url, googleBase) };
  }
  if (/\/anthropic(\/|$)/.test(lower)) {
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
