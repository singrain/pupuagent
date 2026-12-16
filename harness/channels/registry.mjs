import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';

// Channel config in three files: visible config, secret (0600), session map.
// Secrets are separate so exporting/viewing config never carries them.
const EMPTY_BINDINGS = { bindings: [] };

export class ChannelRegistry {
  constructor(root) {
    this.root = root;
    this.configPath = join(root, 'channels.json');
    this.secretPath = join(root, 'channel-secrets.json');
    this.bindingsPath = join(root, 'channel-bindings.json');
  }

  async _configs() { return (await readJson(this.configPath, { channels: {} }))?.channels || {}; }
  async _secrets() { return readJson(this.secretPath, {}) || {}; }
  async _bindings() { const value = await readJson(this.bindingsPath, EMPTY_BINDINGS); return Array.isArray(value?.bindings) ? value.bindings : []; }

  async channel(channelId) { return (await this._configs())[channelId] || null; }
  async secret(channelId) { return (await this._secrets())[channelId] || null; }

  async save(channelId, { botId, secret, enabled = true }) {
    const configs = await this._configs();
    configs[channelId] = { ...(configs[channelId] || {}), botId: String(botId || '').trim(),
      enabled: enabled !== false, updatedAt: new Date().toISOString() };
    await writeJson(this.configPath, { channels: configs });
    if (typeof secret === 'string' && secret.trim()) {
      const secrets = await this._secrets();
      secrets[channelId] = secret.trim();
      await writeJson(this.secretPath, secrets);
      // writeJson uses temp + rename; umask applies, so tighten the secret file explicitly.
      await chmod(this.secretPath, 0o600).catch(() => {});
    }
    return configs[channelId];
  }

  /// Disconnect but keep credentials, so reconnecting needn't retype.
  async setEnabled(channelId, enabled) {
    const configs = await this._configs();
    if (!configs[channelId]) return null;
    configs[channelId].enabled = enabled === true;
    await writeJson(this.configPath, { channels: configs });
    return configs[channelId];
  }

  async clear(channelId) {
    const configs = await this._configs();
    delete configs[channelId];
    await writeJson(this.configPath, { channels: configs });
    const secrets = await this._secrets();
    if (channelId in secrets) { delete secrets[channelId]; await writeJson(this.secretPath, secrets); await chmod(this.secretPath, 0o600).catch(() => {}); }
    const bindings = await this._bindings();
    await writeJson(this.bindingsPath, { bindings: bindings.filter(item => item.channelId !== channelId) });
    return { ok: true };
  }

  async bindings() { return this._bindings(); }

  async binding(channelId, chatKey) {
    return (await this._bindings()).find(item => item.channelId === channelId && item.chatKey === chatKey) || null;
  }

  async bind({ channelId, chatKey, sessionId, title, userId }) {
    const bindings = await this._bindings();
    const existing = bindings.findIndex(item => item.channelId === channelId && item.chatKey === chatKey);
    const now = new Date().toISOString();
    const record = { channelId, chatKey, sessionId, title, userId: userId || null,
      createdAt: existing >= 0 ? bindings[existing].createdAt : now, lastActiveAt: now };
    if (existing >= 0) bindings[existing] = record; else bindings.push(record);
    await writeJson(this.bindingsPath, { bindings });
    return record;
  }

  async touch({ channelId, chatKey }) {
    const bindings = await this._bindings();
    const record = bindings.find(item => item.channelId === channelId && item.chatKey === chatKey);
    if (!record) return;
    record.lastActiveAt = new Date().toISOString();
    await writeJson(this.bindingsPath, { bindings });
  }

  /// Sync the map when a session is deleted or renamed.
  async dropSession(sessionId) {
    const bindings = await this._bindings();
    const kept = bindings.filter(item => item.sessionId !== sessionId);
    if (kept.length !== bindings.length) await writeJson(this.bindingsPath, { bindings: kept });
    return kept.length !== bindings.length;
  }

  async renameSession(sessionId, title) {
    const bindings = await this._bindings();
    let changed = false;
    for (const item of bindings) if (item.sessionId === sessionId) { item.title = title; changed = true; }
    if (changed) await writeJson(this.bindingsPath, { bindings });
    return changed;
  }
}

export const maskSecret = secret => {
  const value = String(secret || '');
  return value.length <= 4 ? '****' : `****${value.slice(-4)}`;
};
