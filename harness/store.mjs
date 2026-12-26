import { copyFile, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRepository } from './store/memory.mjs';
import { declaredModelLimits } from './model-limits.mjs';
import { profileIdentity, profilesWithCurrent, rememberProfile } from './model-profiles.mjs';
import { sessionSummaries } from './agent/session-summary.mjs';

export async function readJson(path, fallback, { recover = false, onRecovery } = {}) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    if (!(error instanceof SyntaxError)) throw error;
    if (recover) {
      let backup;
      try { backup = await readFile(`${path}.bak`, 'utf8'); JSON.parse(backup); }
      catch { throw new Error(`JSON_DAMAGED: ${path}；原文件保留，没有可用备份。`); }
      // Retain the damaged bytes before restoring a known-good generation.
      await copyFile(path, `${path}.corrupt-${Date.now()}`);
      await writeFile(`${path}.restore.tmp`, backup, { mode: 0o600 });
      await rename(`${path}.restore.tmp`, path);
      onRecovery?.(path);
      return JSON.parse(backup);
    }
    throw new Error(`JSON_DAMAGED: ${path}；原文件和备份保留，需要恢复后再启动，未重置数据。`);
  }
}
const writes = new Map();
export async function writeJson(path, value) {
  const serialized = JSON.stringify(value, null, 2);
  const previous = writes.get(path) || Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    const temporary = `${path}.tmp`;
    try {
      const previous = await readFile(path, 'utf8');
      JSON.parse(previous);
      await writeFile(`${path}.bak.tmp`, previous, { mode: 0o600 });
      await rename(`${path}.bak.tmp`, `${path}.bak`);
    } catch (error) {
      // Never overwrite a damaged original (or its last good backup).
      if (error.code !== 'ENOENT') throw error;
    }
    await writeFile(temporary, serialized, { mode: 0o600 });
    await rename(temporary, path);
  });
  writes.set(path, current);
  try { await current; }
  finally { if (writes.get(path) === current) writes.delete(path); }
}
const memoryId = () => `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
// Only obvious credential shapes are refused. A preference that merely mentions
// words like "token" is still a preference and must stay storable.
const secretShapes = [
  /sk-[A-Za-z0-9_-]{12,}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /AKIA[0-9A-Z]{16}/,
  /AIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?:密码|密钥|password|passwd|secret)\s*[:：=是]\s*\S+/i,
];
export const containsSecret = text => secretShapes.some(pattern => pattern.test(text));
function normalizeMemory(entry) {
  if (typeof entry === 'string') {
    const text = entry.trim();
    return text ? { id: memoryId(), text, createdAt: null } : null;
  }
  if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) return null;
  return { id: typeof entry.id === 'string' && entry.id ? entry.id : memoryId(), text: entry.text,
    createdAt: entry.createdAt || null,
    ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}) };
}

export class AppStore {
  constructor(root) { this.root = root; this.recoveries = []; }
  async init() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const defaultCharacter = await readJson(fileURLToPath(new URL('./character.json', import.meta.url)));
    this.character = await readJson(join(this.root, 'character.json'), defaultCharacter, { recover: true, onRecovery: path => this.recoveries.push(path) });
    await writeJson(join(this.root, 'character.json'), this.character);
    this.config = await readJson(join(this.root, 'model.json'), null, { recover: true, onRecovery: path => this.recoveries.push(path) });
    // Every setup the user has completed, most recent first. Switching back to one of these is
    // what the model page offers, so it is read eagerly and kept in memory alongside the config.
    this.modelHistory = await readJson(join(this.root, 'models.json'), [], { recover: true, onRecovery: path => this.recoveries.push(path) });
    if (!Array.isArray(this.modelHistory)) this.modelHistory = [];
    // The profile already configured on this machine must not vanish for predating the list.
    // Merging in memory is not enough — merge once at startup instead of relying on
    // saved-at-the-time luck.
    await this.adoptCurrentModel();
    this.memory = new MemoryRepository(this.root);
    await this.memory.init(async () => {
      const stored = await readJson(join(this.root, 'memory.json'), [], { recover: true, onRecovery: path => this.recoveries.push(path) });
      if (!Array.isArray(stored)) throw new Error('MEMORY_DAMAGED: 记忆格式异常，原文件保留，未重置数据。');
      return stored.map(entry => {
        const memory = normalizeMemory(entry);
        if (!memory) throw new Error('MEMORY_DAMAGED: 存在无法识别的记忆条目，原文件保留，未丢弃。');
        return memory;
      });
    });
    this.memoryWarnings = this.memory.warnings;
    // SQLite is authoritative after the committed migration. Remove obsolete JSON
    // generations before serving requests, including after an interrupted cleanup.
    for (const name of await readdir(this.root)) {
      if (/^memory\.json(?:$|\.bak(?:\.tmp)?$|\.tmp$|\.restore\.tmp$|\.corrupt-\d+$)/.test(name)) await unlink(join(this.root, name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
  get memories() { return this.memory.list(); }

  async saveConfig(config) {
    // Only non-secret connection metadata is stored here.
    const declared = declaredModelLimits(config);
    this.config = { provider: config.provider, model: config.model,
      ...(config.baseUrl ? { baseUrl: config.baseUrl, api: config.api } : {}),
      ...(declared.contextWindow ? { contextWindow: declared.contextWindow } : {}),
      ...(declared.maxTokens ? { maxTokens: declared.maxTokens } : {}),
      ...(declared.modelMaxOutput ? { modelMaxOutput: declared.modelMaxOutput } : {}) };
    await writeJson(join(this.root, 'model.json'), this.config);
    // Remembering happens here rather than at the end of the setup conversation so that a config
    // reached by any route — setup, a capacity edit, a future import — lands in the same list.
    const remembered = rememberProfile(this.modelHistory, this.config);
    if (JSON.stringify(remembered) !== JSON.stringify(this.modelHistory)) {
      this.modelHistory = remembered;
      await writeJson(join(this.root, 'models.json'), this.modelHistory);
    }
  }
  /**
   * Add the already-configured profile into the list.
   *
   * The list only records saves, and this config may predate it (upgraders).
   * Merge once at startup, then saving takes over.
   */
  async adoptCurrentModel() {
    if (!this.config?.model) return;
    const remembered = rememberProfile(this.modelHistory, this.config);
    if (JSON.stringify(remembered) === JSON.stringify(this.modelHistory)) return;
    this.modelHistory = remembered;
    await writeJson(join(this.root, 'models.json'), this.modelHistory);
  }
  /** The remembered setups, with the one currently in service marked. */
  get modelProfiles() {
    // Reading still merges, so a setup reached between two launches shows up immediately rather
    // than only after the next restart.
    const merged = rememberProfile(this.modelHistory, this.config || {});
    return profilesWithCurrent(merged, this.config);
  }
  findModelProfile(id) {
    if (typeof id !== 'string' || !id) return null;
    if (profileIdentity(this.config || {}) === id) return { ...this.config, id, current: true };
    return this.modelHistory.find(item => item?.id === id) || null;
  }
  async forgetModelProfile(id) {
    // The active setup cannot be forgotten: it is still configured, so it would reappear on the
    // next read and the button would look broken. Switch away first.
    if (profileIdentity(this.config || {}) === id) return false;
    const before = this.modelHistory.length;
    this.modelHistory = this.modelHistory.filter(item => item?.id !== id);
    if (this.modelHistory.length === before) return false;
    await writeJson(join(this.root, 'models.json'), this.modelHistory);
    return true;
  }
  checkMemoryText(text) {
    const value = String(text ?? '').trim();
    if (!value || value.length > 500) throw new Error('记忆内容需要是 1 到 500 字的一段文字。');
    if (containsSecret(value)) throw new Error('这段内容看起来包含密钥或密码，不适合存入记忆。请只保存偏好或约定本身。');
    return value;
  }
  matchMemories(query) { return this.memory.match(query); }
  requireOneMemory(query) { return this.memory.one(query); }
  async remember(text, options = {}) { return this.memory.add(this.checkMemoryText(text), options); }
  async updateMemory(query, nextText, options = {}) { return this.memory.update(query, this.checkMemoryText(nextText), options); }
  async forget(query, options = {}) { return this.memory.forget(query, options.revision); }
  searchMemories(query, options = {}) { return this.memory.search(query, options); }
  recallMemories(query, options = {}) { return this.memory.recall(query, options); }
  memoryVersions(key) {
    const entry = this.memory.get(key);
    if (!entry) throw new Error('没有找到这条记忆。');
    return this.memory.list({ all: true }).filter(e => e.family === entry.family)
      .map(({ id, text, updatedAt, supersededBy }) => ({ id, text, updatedAt, supersededBy }));
  }
  async memorySource(key) {
    const entry = this.memory.get(key);
    if (!entry) throw new Error('没有找到这条记忆。');
    if (!entry.source) return { available: false, reason: '旧版记忆，来源未知' };
    const source = entry.source;
    if (source.type === 'direct') {
      const text = this.memory.directSource(source.messageId);
      return text ? { available: true, text, ...source } : { available: false, reason: '来源已删除' };
    }
    const { SessionManager } = await import('@earendil-works/pi-coding-agent');
    const sessions = join(this.root, 'sessions');
    // Only the path is needed; no reading every session end to end.
    const item = (await sessionSummaries(sessions)).find(s => s.id === source.sessionId);
    if (!item) return { available: false, reason: '来源对话已删除或不可用' };
    const manager = SessionManager.open(item.path, sessions, this.root);
    const original = manager.getEntry(source.messageId);
    if (original?.type !== 'message' || original.message.role !== 'user') return { available: false, reason: '来源消息已删除或不可用' };
    const text = typeof original.message.content === 'string' ? original.message.content : original.message.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    return { available: true, text: source.userTextLength ? text.slice(0, source.userTextLength) : text, createdAt: original.timestamp, ...source };
  }
}
