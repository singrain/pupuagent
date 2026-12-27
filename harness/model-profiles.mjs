import { modelEndpoint } from './api-style.mjs';
import { createHash } from 'node:crypto';

/**
 * Which keychain entry a model's credentials belong to.
 *
 * A key belongs to a *service*, not to one model: two models on the same endpoint share it, and
 * two endpoints that happen to sell the same model do not. Hashing the pair gives a stable account
 * name that says nothing about the secret and nothing about the URL's own spelling — the trailing
 * slash is dropped first so `https://x/v1` and `https://x/v1/` do not become two entries.
 */
export function serviceAccount(config) {
  const provider = String(config?.provider || 'custom');
  const baseUrl = String(config?.baseUrl || '').replace(/\/+$/, '');
  return `svc-${createHash('sha256').update(`${provider}\n${baseUrl}`).digest('hex').slice(0, 24)}`;
}

/** Identity of one remembered setup: the service plus the model chosen on it. */
export function profileIdentity(config) {
  return `${serviceAccount(config)}:${String(config?.model || '').trim().toLowerCase()}`;
}

/**
 * Turns a submitted setup form into a key and a config, or refuses it.
 *
 * Kept out of the request handler so the field rules can be tested without a live engine.
 * Every refusal names the field that is actually wrong — a form that answers "invalid" for
 * an empty model name tells the user nothing they can act on.
 */
export function createCandidate(request) {
  const key = typeof request?.key === 'string' ? request.key.trim() : '';
  if (!key) throw new Error('MODEL_KEY_MISSING');
  const model = String(request?.model || '').trim();
  if (!model) throw new Error('MODEL_NAME_MISSING');
  const provider = String(request?.provider || '').trim() || 'pupu-custom';
  const baseUrl = String(request?.baseUrl || '').trim().replace(/\/+$/, '');
  const api = String(request?.api || '').trim();
  const realtimeProvider = String(request?.realtimeProvider || '').trim();
  if (/[\r\n]/.test(key) || key.length > 8192) throw Error('MODEL_AUTH');
  const endpoint = baseUrl && request.action !== 'create_live'
    ? modelEndpoint({ baseUrl, api, provider })
    : { ...(baseUrl && { baseUrl }), ...(api && { api }) };
  return {
    key,
    config: {
      provider,
      model,
      ...endpoint,
      ...(realtimeProvider ? { realtimeProvider } : {}),
    },
  };
}

/**
 * What a remembered setup keeps. Only non-secret connection metadata — the key lives in the
 * system keychain and is addressed by `account`, never copied here.
 */
export function profileOf(config, at) {
  const provider = String(config?.provider || 'custom');
  const model = String(config?.model || '').trim();
  return {
    id: profileIdentity(config),
    provider,
    model,
    ...(config?.baseUrl ? { baseUrl: String(config.baseUrl) } : {}),
    ...(config?.api ? { api: String(config.api) } : {}),
    account: serviceAccount(config),
    at,
  };
}

/**
 * Adds a setup to the front of the list, or moves an existing one there.
 *
 * Re-saving a setup that is already remembered keeps its original timestamp: changing the
 * compaction budget is not the same as having just switched to it, and letting capacity edits
 * reshuffle the list would make the order meaningless.
 */
export function rememberProfile(list, config, at = new Date().toISOString()) {
  const items = Array.isArray(list) ? list.filter(item => item && typeof item === 'object') : [];
  if (!String(config?.model || '').trim()) return items;
  const id = profileIdentity(config);
  const previous = items.find(item => item.id === id);
  const entry = profileOf(config, previous?.at || at);
  return [entry, ...items.filter(item => item.id !== id)].slice(0, 12);
}

/** Marks exactly one entry as the one in service, matched on identity rather than on position. */
export function profilesWithCurrent(list, config) {
  const current = config && config.model ? profileIdentity(config) : null;
  const items = Array.isArray(list) ? list : [];
  return {
    current,
    profiles: items.map(item => ({ ...item, current: item.id === current })),
  };
}

/**
 * Switching mid-turn is refused, and it says so with its own code.
 *
 * The turn would otherwise finish on a config it started without — half the run on one service,
 * half on another — and the switch itself would queue a probe behind the work already running.
 * Same shape as the ability switches, which have always refused while busy.
 */
export function refuseWhileWorking(working) {
  if (working) throw Error('MODEL_BUSY');
}
