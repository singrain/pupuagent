import { modelEndpoint } from './api-style.mjs';

/// Fetch the model list from the provider.
///
/// Three protocols, three list shapes and auth schemes, dispatched by api:
///   - OpenAI-compatible: `GET {base}/models`, `Authorization: Bearer`, `{data:[{id}]}`
///   - Anthropic：  `GET {base}/models`，`x-api-key` + `anthropic-version`，`{data:[{id,display_name}]}`
///   - Gemini：     `GET {base}/models`，`x-goog-api-key`，`{models:[{name:"models/..."}]}`
///
/// Failure throws; the caller falls back to the built-in list or manual entry.

const TIMEOUT_MS = 8000;

/// Anthropic requires a version header or returns 400.
const ANTHROPIC_VERSION = '2023-06-01';

export function modelListSupported(api) {
  return api === 'openai-completions' || api === 'openai-responses'
    || api === 'anthropic-messages' || api === 'google-generative-ai';
}

/// Auth headers differ per protocol; keys go in headers, never URLs (URLs are logged).
function authHeaders(api, key) {
  if (api === 'anthropic-messages') {
    return { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION };
  }
  if (api === 'google-generative-ai') return { 'x-goog-api-key': key };
  return { Authorization: `Bearer ${key}` };
}

/// Return model id array; non-200, timeout, bad shape are all failures.
export async function fetchModelList({ baseUrl, api, key }, { fetchImpl = fetch } = {}) {
  if (!modelListSupported(api)) throw new Error('MODEL_LIST_UNSUPPORTED');
  if (!key) throw new Error('MODEL_LIST_NO_KEY');
  const root = String(baseUrl || '').replace(/\/+$/, '');
  if (!root) throw new Error('MODEL_LIST_NO_URL');

  let response;
  try {
    response = await fetchImpl(`${root}/models`, {
      redirect: 'error',
      headers: { ...authHeaders(api, key), 'User-Agent': 'pupu' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('MODEL_LIST_UNREACHABLE');
  }
  if (!response.ok) throw new Error(`MODEL_LIST_HTTP_${response.status}`);

  if (Number(response.headers?.get('content-length')) > 4194304) throw Error('MODEL_LIST_BAD_JSON');
  let payload;
  try { payload = await response.json(); } catch { throw new Error('MODEL_LIST_BAD_JSON'); }
  // OpenAI and Anthropic use data; Gemini uses models.
  const rows = Array.isArray(payload?.data) ? payload.data
    : Array.isArray(payload?.models) ? payload.models
    : [];
  const ids = rows
    .map(row => (typeof row === 'string' ? row : row?.id ?? row?.name))
    .filter(id => typeof id === 'string' && id.trim())
    // Gemini returns `models/gemini-x`; users need the tail.
    .map(id => id.replace(/^models\//, '').trim());
  const unique = [...new Set(ids)];
  if (!unique.length) throw new Error('MODEL_LIST_EMPTY');
  return unique.sort((a, b) => a.localeCompare(b));
}

// Discovery never reads a saved key and never activates or persists the candidate.
export async function discoverModels(request, options = {}) {
  const endpoint = modelEndpoint(request, options);
  const key = typeof request.key === 'string' ? request.key.trim() : '';
  if (!key || key.length > 8192 || /[\r\n]/.test(key)) throw Error('MODEL_KEY_MISSING');
  try {
    const names = await fetchModelList({ ...endpoint, key }, options);
    return { api: endpoint.api, models: names.filter(id => id.length <= 256 && !/[\x00-\x1f]/.test(id) && !id.includes(key)).slice(0, 2000) };
  } catch (error) {
    const reason = error.message;
    const code = /^MODEL_LIST_HTTP_40[13]$/.test(reason) ? 'MODEL_AUTH'
      : reason === 'MODEL_LIST_HTTP_429' ? 'MODEL_RATE_LIMIT'
      : reason === 'MODEL_LIST_UNREACHABLE' ? 'MODEL_ADDRESS' : 'MODEL_LIST_UNAVAILABLE';
    return { api: endpoint.api, models: [], error: code };
  }
}
