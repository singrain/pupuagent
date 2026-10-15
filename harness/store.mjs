import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { declaredModelLimits } from './model-limits.mjs';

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
// Reasoning effort is a supported setting, but only these values are accepted.
export const THINKING_LEVELS = ['off', 'low', 'medium', 'high'];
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
function normalizeMemory(entry) {
  if (typeof entry === 'string') {
    const text = entry.trim();
    return text ? { id: memoryId(), text, createdAt: new Date().toISOString() } : null;
  }
  if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) return null;
  return { id: typeof entry.id === 'string' && entry.id ? entry.id : memoryId(), text: entry.text,
    createdAt: entry.createdAt || new Date().toISOString(),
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
    const stored = await readJson(join(this.root, 'memory.json'), [], { recover: true, onRecovery: path => this.recoveries.push(path) });
    // Older entries had no stable id, so give each one an id. A single memory can
    // then be corrected or removed on its own instead of by substring matching.
    this.memories = Array.isArray(stored) ? stored.map(normalizeMemory).filter(Boolean) : [];
    if (JSON.stringify(this.memories) !== JSON.stringify(stored)) await writeJson(join(this.root, 'memory.json'), this.memories);
  }
  async saveConfig(config) {
    // Only non-secret connection metadata is stored here.
    const declared = declaredModelLimits(config);
    const thinkingLevel = THINKING_LEVELS.includes(config.thinkingLevel) ? config.thinkingLevel : null;
    this.config = { provider: config.provider, model: config.model,
      ...(config.baseUrl ? { baseUrl: config.baseUrl, api: config.api } : {}),
      ...(declared.contextWindow ? { contextWindow: declared.contextWindow } : {}),
      ...(declared.maxTokens ? { maxTokens: declared.maxTokens } : {}),
      ...(declared.modelMaxOutput ? { modelMaxOutput: declared.modelMaxOutput } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}) };
    await writeJson(join(this.root, 'model.json'), this.config);
  }
  checkMemoryText(text) {
    const value = String(text ?? '').trim();
    if (!value || value.length > 500) throw new Error('记忆内容需要是 1 到 500 字的一段文字。');
    if (secretShapes.some(pattern => pattern.test(value))) throw new Error('这段内容看起来包含密钥或密码，不适合存入记忆。请只保存偏好或约定本身。');
    return value;
  }
  matchMemories(query) {
    const value = String(query ?? '').trim();
    if (!value) return [];
    const byId = this.memories.filter(m => m.id === value);
    return byId.length ? byId : this.memories.filter(m => m.text.includes(value));
  }
  requireOneMemory(query) {
    const matches = this.matchMemories(query);
    if (!matches.length) throw new Error(`没有找到包含「${query}」的记忆。`);
    if (matches.length > 1) throw new Error(`「${query}」匹配到 ${matches.length} 条记忆，为避免误删请说得更具体：\n${matches.map(m => `• [${m.id}] ${m.text}`).join('\n')}`);
    return matches[0];
  }
  async remember(text) {
    text = this.checkMemoryText(text);
    const existing = this.memories.find(m => m.text === text);
    if (existing) return existing;
    const entry = { id: memoryId(), text, createdAt: new Date().toISOString() };
    this.memories.push(entry);
    await writeJson(join(this.root, 'memory.json'), this.memories);
    return entry;
  }
  async updateMemory(query, nextText) {
    const target = this.requireOneMemory(query);
    const text = this.checkMemoryText(nextText);
    if (this.memories.some(m => m.text === text && m.id !== target.id)) throw new Error('改后的内容和另一条记忆完全一样，没有改动。');
    const before = target.text;
    target.text = text;
    target.updatedAt = new Date().toISOString();
    await writeJson(join(this.root, 'memory.json'), this.memories);
    return { entry: target, before };
  }
  async forget(query) {
    const target = this.requireOneMemory(query);
    this.memories = this.memories.filter(m => m.id !== target.id);
    await writeJson(join(this.root, 'memory.json'), this.memories);
    return target;
  }
}
