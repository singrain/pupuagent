/// 从服务端拉模型清单。
///
/// 三种协议的列表端点形状不一样，认证方式也不一样，所以按 api 分派：
///   - OpenAI 兼容：`GET {base}/models`，`Authorization: Bearer`，`{data:[{id}]}`
///   - Anthropic：  `GET {base}/models`，`x-api-key` + `anthropic-version`，`{data:[{id,display_name}]}`
///   - Gemini：     `GET {base}/models`，`x-goog-api-key`，`{models:[{name:"models/..."}]}`
///
/// 拉不到就抛错，调用方退回内置清单或手填——绝不能因为列表拿不到就把设置卡住。

const TIMEOUT_MS = 8000;

/// Anthropic 要求带版本头，否则直接 400。
const ANTHROPIC_VERSION = '2023-06-01';

export function modelListSupported(api) {
  return api === 'openai-completions' || api === 'openai-responses'
    || api === 'anthropic-messages' || api === 'google-generative-ai';
}

/// 每种协议的认证头都不一样；密钥永远走头，不进 URL（URL 会进日志和 shell 历史）。
function authHeaders(api, key) {
  if (api === 'anthropic-messages') {
    return { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION };
  }
  if (api === 'google-generative-ai') return { 'x-goog-api-key': key };
  return { Authorization: `Bearer ${key}` };
}

/// 返回模型 id 数组；非 200、超时、结构不对都算失败。
export async function fetchModelList({ baseUrl, api, key }, { fetchImpl = fetch } = {}) {
  if (!modelListSupported(api)) throw new Error('MODEL_LIST_UNSUPPORTED');
  if (!key) throw new Error('MODEL_LIST_NO_KEY');
  const root = String(baseUrl || '').replace(/\/+$/, '');
  if (!root) throw new Error('MODEL_LIST_NO_URL');

  let response;
  try {
    response = await fetchImpl(`${root}/models`, {
      headers: { ...authHeaders(api, key), 'User-Agent': 'pupu' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('MODEL_LIST_UNREACHABLE');
  }
  if (!response.ok) throw new Error(`MODEL_LIST_HTTP_${response.status}`);

  let payload;
  try { payload = await response.json(); } catch { throw new Error('MODEL_LIST_BAD_JSON'); }
  // OpenAI 与 Anthropic 都是 data，Gemini 是 models。
  const rows = Array.isArray(payload?.data) ? payload.data
    : Array.isArray(payload?.models) ? payload.models
    : [];
  const ids = rows
    .map(row => (typeof row === 'string' ? row : row?.id ?? row?.name))
    .filter(id => typeof id === 'string' && id.trim())
    // Gemini 给的是 `models/gemini-x`，用户要填的是后半截。
    .map(id => id.replace(/^models\//, '').trim());
  const unique = [...new Set(ids)];
  if (!unique.length) throw new Error('MODEL_LIST_EMPTY');
  return unique.sort((a, b) => a.localeCompare(b));
}
