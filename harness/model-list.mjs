/// 从服务端拉模型清单。
///
/// 首期只做 OpenAI 兼容的两个端点：`GET {baseUrl}/models`，认 `{data:[{id}]}`。
/// 其它协议（Anthropic 的 `models`、Gemini 的 `models.list`）返回结构不同，等这一轮稳了再说。
///
/// 拉不到就抛错，调用方退回手填——绝不能因为列表拿不到就让用户卡住。

const TIMEOUT_MS = 8000;

/// 这个接口风格支不支持拉清单。不支持的直接跳过，不浪费一次请求。
export function modelListSupported(api) {
  return api === 'openai-completions' || api === 'openai-responses';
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
      headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'pupu' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('MODEL_LIST_UNREACHABLE');
  }
  if (!response.ok) throw new Error(`MODEL_LIST_HTTP_${response.status}`);

  let payload;
  try { payload = await response.json(); } catch { throw new Error('MODEL_LIST_BAD_JSON'); }
  const rows = Array.isArray(payload?.data) ? payload.data
    : Array.isArray(payload?.models) ? payload.models
    : [];
  const ids = rows
    .map(row => (typeof row === 'string' ? row : row?.id ?? row?.name))
    .filter(id => typeof id === 'string' && id.trim())
    // Gemini 风格的 `models/gemini-x` 去掉前缀，免得用户选完还得自己改。
    .map(id => id.replace(/^models\//, '').trim());
  const unique = [...new Set(ids)];
  if (!unique.length) throw new Error('MODEL_LIST_EMPTY');
  return unique.sort((a, b) => a.localeCompare(b));
}
