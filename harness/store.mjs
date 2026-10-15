import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
export class AppStore {
  constructor(root) { this.root = root; this.recoveries = []; }
  async init() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const defaultCharacter = await readJson(fileURLToPath(new URL('./character.json', import.meta.url)));
    this.character = await readJson(join(this.root, 'character.json'), defaultCharacter, { recover: true, onRecovery: path => this.recoveries.push(path) });
    await writeJson(join(this.root, 'character.json'), this.character);
    this.config = await readJson(join(this.root, 'model.json'), null, { recover: true, onRecovery: path => this.recoveries.push(path) });
    this.memories = await readJson(join(this.root, 'memory.json'), [], { recover: true, onRecovery: path => this.recoveries.push(path) });
  }
  async saveConfig(config) {
    // Only non-secret connection metadata is stored here.
    this.config = { provider: config.provider, model: config.model,
      ...(config.baseUrl ? { baseUrl: config.baseUrl, api: config.api } : {}) };
    await writeJson(join(this.root, 'model.json'), this.config);
  }
  async remember(text) {
    text = text.trim();
    if (!text || text.length > 500 || /(?:sk-[\w-]{10,}|api.?key|密钥|密码|token|bearer\s)/i.test(text)) {
      throw new Error('这类内容不适合存入记忆。');
    }
    if (!this.memories.some(m => m.text === text)) {
      this.memories.push({ text, createdAt: new Date().toISOString() });
      await writeJson(join(this.root, 'memory.json'), this.memories);
    }
  }
  async forget(text) {
    this.memories = this.memories.filter(m => !m.text.includes(text));
    await writeJson(join(this.root, 'memory.json'), this.memories);
  }
}
