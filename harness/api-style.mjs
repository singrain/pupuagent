/// 一个地址说的是哪种接口。
///
/// 同一个服务商常有四种写法并存：`/openai/v1/chat/completions`、
/// `/openai/v1/responses`、`/anthropic/v1/messages`、
/// `/google/v1beta/models/<model>:generateContent`。它们长得像，走的协议却不同，
/// 用错方式连上去只会得到一个看不懂的 400。所以地址先看一眼：能认出来就直接认，
/// 认不出来（比如 `/openai/v1` 后面既可以接 chat 也可以接 responses）再问一句。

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

/// 认出这个地址该用哪种接口。
///
/// 返回 `{ api, baseUrl }`：`api` 可能是 null（认不出来，得问人），`baseUrl` 是把
/// 端点尾巴去掉之后的根地址——用户常常把整个 `.../chat/completions` 一起贴进来，
/// 我们的连接层要的是根。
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
  // 有人只贴到模型名（`.../v1beta/models/gemini-4-argon`），方法尾巴没带；一样得把模型名
  // 一起去掉，否则请求会拼成 `.../models/gemini-4-argon/models/gemini-4-argon:generateContent`。
  const googleBase = path.replace(/\/models\/[^/]+$/i, '');
  const googleLower = googleBase.toLowerCase();
  if (/\/v1beta\d*$/.test(googleLower) || /\/google(\/|$)/.test(googleLower)) {
    return { api: 'google-generative-ai', baseUrl: rebuild(url, googleBase) };
  }
  if (/\/anthropic(\/|$)/.test(lower)) {
    return { api: 'anthropic-messages', baseUrl: rebuild(url, path) };
  }
  // `/openai/v1` 本身两种都可能，别硬猜。
  return { api: null, baseUrl: rebuild(url, path) };
}

/// 从用户说的话里认出接口方式。认不出来返回 null。
export function apiStyleFromText(text) {
  const said = String(text || '').toLowerCase().trim();
  if (!said) return null;
  if (/默认|openai兼容|chat\s*completions?|聊天补全/.test(said)) return 'openai-completions';
  if (/responses?$|responses\b|响应/.test(said)) return 'openai-responses';
  if (/anthropic|claude|messages/.test(said)) return 'anthropic-messages';
  if (/gemini|google|generative/.test(said)) return 'google-generative-ai';
  // 最后才认光秃秃的 OpenAI：它后面还可能跟着 Responses，那个已经在上面挑走了。
  if (/openai/.test(said)) return 'openai-completions';
  return null;
}
