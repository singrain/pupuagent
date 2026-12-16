import { DatabaseSync } from 'node:sqlite';
import { chmod } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export const memoryLimits = Object.freeze({ pinnedCharacters: 2000, characters: 6000, entries: 12, coreEntries: 4 });
// Strength affects ranking only, not survival: used raises it slightly, idle decays with a floor.
export const memoryStrength = Object.freeze({ initial: 0.5, pinned: 0.8, floor: 0.2, halfLifeDays: 90, gain: 0.12 });

const strengthAt = (entry, now = Date.now()) => {
  const base = Math.max(memoryStrength.floor, typeof entry.strength === 'number' ? entry.strength : memoryStrength.initial);
  const idle = entry.lastUsedAt ? (now - Date.parse(entry.lastUsedAt)) / 86400000 : 0;
  if (!(idle > 0)) return base;
  return Math.max(memoryStrength.floor, base * 0.5 ** (idle / memoryStrength.halfLifeDays));
};
const id = () => `m-${randomUUID()}`;
const normalize = text => String(text ?? '').normalize('NFKC').toLowerCase();
const words = text => {
  const out = [];
  for (const part of normalize(text).matchAll(/[\p{Script=Han}]+|[a-z0-9_]+/gu)) {
    const s = part[0];
    if (/\p{Script=Han}/u.test(s)) {
      const chars = [...s];
      if (chars.length === 1) out.push(s);
      for (let n = 0; n < chars.length - 1; n++) out.push(chars.slice(n, n + 2).join(''));
    } else out.push(s);
  }
  return [...new Set(out)].slice(0, 100);
};
const aliases = text => normalize(text).replace(/噗噗|普普|pupu/g, ' pupu 噗噗 ');
const validateMeta = (options = {}) => {
  const kind = options.kind ?? 'preference', scope = options.scope?.trim() || 'global';
  if (!['preference', 'profile', 'project', 'event'].includes(kind) || scope.length > 120 || /[\r\n]/.test(scope)) throw new Error('记忆类型或适用项目不正确。');
  // Projects anchor by session id: names change and clash; scope stores names for display.
  const project = String(options.project ?? '').trim() || null;
  if (project && !/^[\w-]{1,64}$/.test(project)) throw new Error('记忆归属的项目不正确。');
  return { kind, scope, project, pinned: options.pinned === true ? 1 : 0 };
};
// Classification of explicitly saved facts, not extraction from conversation.
const profileLanguages = new Set(['中文', '汉语', '普通话', '英文', '英语', '日语', '韩语', '法语', '德语', '西班牙语', '葡萄牙语', '俄语', '阿拉伯语', '印地语', 'chinese', 'english', 'japanese', 'korean', 'french', 'german', 'spanish', 'portuguese', 'russian', 'arabic', 'hindi', 'italian']);
// Use complete, unambiguous clauses. A model-supplied kind is not evidence.
export function isCorePreference(text) {
  const clauses = String(text ?? '').normalize('NFKC').trim().split(/[，,。；;\n]+/u)
    .map(clause => clause.trim().replace(/[.!?！]+$/u, '').trim()).filter(Boolean);
  if (!clauses.length) return false;
  const nameValue = value => /^[\p{L}\p{N}][\p{L}\p{N} .·_-]{0,31}$/u.test(value);
  const unquote = value => value.replace(/^[「『“"']+|[」』”"']+$/gu, '').trim();
  return clauses.every(clause => {
    const named = /^(?:(?:用户|我)(?:的)?(?:名字|姓名|称呼)(?:是|为|叫|[:：])|我叫|用户叫(?![我你他她它们]))\s*(.+)$/u.exec(clause);
    if (named) {
      const value = unquote(named[1]);
      if (clause.startsWith('用户叫')) {
        if (/^[我你他她它们]/u.test(value) || /(?:日志|任务|文件|代码|服务|启动|停止|检查|处理|修改|外卖)/u.test(value)) return false;
        if (!/^(?:[\p{Script=Han}]{2,4}|[a-z][a-z .·_-]{0,31})$/iu.test(value)) return false;
      }
      return nameValue(value);
    }
    const address = /^(?:(?:请|以后|今后|始终|一律|都|就|可以)\s*)*(?:称呼我(?:为)?|叫我|别叫我|不要叫我)\s*(.+)$/u.exec(clause);
    if (address) {
      const value = unquote(address[1]);
      return !/^(?:去|来|帮|把|看|做|给|用|处理|修改|检查)/u.test(value) && nameValue(value);
    }
    const englishName = /^(?:(?:please|always)\s+)?(?:call me|my name is)\s+(.+)$/i.exec(clause);
    if (englishName) {
      const value = unquote(englishName[1]);
      return !/^(?:when|after|before|if|to|once|back|later|at|on)\b/i.test(value) && nameValue(value);
    }
    const languages = [
      /^(?:(?:用户(?:希望|要求|偏好)|我(?:希望|要求)|请|以后|今后|始终|默认)\s*)*(?:回答|回复)(?:一律|都|始终|默认)*\s*(?:用|使用|采用)\s*(.+)$/u,
      /^(?:(?:用户(?:希望|要求|偏好)|我(?:希望|要求)|请|以后|今后|始终|默认)\s*)*(?:用|使用)\s*(.+?)\s*(?:进行)?(?:回答|回复)$/u,
      /^(?:(?:用户|我)(?:的)?)?(?:回答|回复|交流|沟通)(?:的)?语言\s*(?:是|为|[:：=])\s*(.+)$/u,
      /^(?:(?:please|always|by default)\s+)*(?:reply|respond|answer)(?:\s+to me)?\s+(?:in|using)\s+(.+)$/i,
    ];
    return languages.some(pattern => {
      const match = pattern.exec(clause);
      return match && profileLanguages.has(unquote(match[1]).toLowerCase());
    });
  });
}
const memoryProjection = e => ({ id: e.id, text: e.text, scope: e.scope, source: e.source });
const projectionCost = e => JSON.stringify(memoryProjection(e)).length;
function factMeta(text, options = {}, previous) {
  const meta = validateMeta({ ...previous, ...options });
  const profile = meta.scope === 'global' && ['preference', 'profile'].includes(meta.kind) && isCorePreference(text);
  if (options.kind === 'profile' && !profile) throw new Error('无法确认这是一条全局称呼、姓名或回答语言设定。请拆分混合内容，或按普通偏好保存；明确要求常驻时可单独设置。');
  if (profile) {
    meta.kind = 'profile';
    if (options.pinned == null && previous?.kind !== 'profile') meta.pinned = 1;
  } else if (meta.kind === 'profile') meta.kind = 'preference';
  return meta;
}
const decode = row => row && ({ id: row.id, text: row.text, kind: row.kind, scope: row.scope,
  project: row.scope_project || null,
  strength: typeof row.strength === 'number' ? row.strength : 0.5,
  lastUsedAt: row.last_used_at || null,
  pinned: !!row.pinned, createdAt: row.created_at, updatedAt: row.updated_at,
  supersededBy: row.superseded_by, family: row.family, revision: row.revision,
  source: row.source_json ? JSON.parse(row.source_json) : null });

export class MemoryRepository {
  constructor(root) { this.path = join(root, 'memory.sqlite'); }
  async init(loadLegacy) {
    this.db = new DatabaseSync(this.path);
    await chmod(this.path, 0o600);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS facts(id TEXT PRIMARY KEY,text TEXT NOT NULL,kind TEXT NOT NULL,scope TEXT NOT NULL,
        pinned INTEGER NOT NULL,created_at TEXT,updated_at TEXT,superseded_by TEXT,family TEXT NOT NULL,revision INTEGER NOT NULL,
        source_json TEXT);
      CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(id UNINDEXED,terms);
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, fact_id TEXT NOT NULL, action TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS direct_sources(id TEXT PRIMARY KEY,text TEXT NOT NULL);`);
    this.db.exec("INSERT INTO facts_fts(facts_fts,rank) VALUES('secure-delete',1)");
    if (this.db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('MEMORY_DAMAGED: 记忆数据库异常，未重置。');
    const schema = this.db.prepare("SELECT value FROM meta WHERE key='schema'").get();
    const version = Number(schema?.value || 1);
    if (schema && ![1, 2, 3].includes(version)) throw new Error('MEMORY_VERSION_UNSUPPORTED');
    // Old DBs: facts created with IF NOT EXISTS won't grow new columns.
    const columns = this.db.prepare('PRAGMA table_info(facts)').all().map(column => column.name);
    if (!columns.includes('scope_project')) this.db.exec('ALTER TABLE facts ADD COLUMN scope_project TEXT');
    // Strength only affects ranking: use raises, idle lowers, never deletes.
    if (!columns.includes('strength')) this.db.exec('ALTER TABLE facts ADD COLUMN strength REAL NOT NULL DEFAULT 0.5');
    if (!columns.includes('last_used_at')) this.db.exec('ALTER TABLE facts ADD COLUMN last_used_at TEXT');
    if (!schema) {
      const legacy = await loadLegacy();
      this.transaction(() => {
      // Another process may have migrated while the legacy file was being read.
      if (this.db.prepare("SELECT value FROM meta WHERE key='schema'").get()) return;
      const ids = new Set();
      for (const old of legacy || []) {
        const entry = typeof old === 'string' ? { text: old } : old;
        if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) throw new Error('MEMORY_DAMAGED: 旧记忆格式异常，未迁移。');
        const key = typeof entry.id === 'string' && entry.id && !ids.has(entry.id) ? entry.id : id();
        ids.add(key);
        this.insert({ id: key, text: entry.text, createdAt: entry.createdAt || null, updatedAt: entry.updatedAt || null,
          kind: 'preference', scope: 'global', pinned: 0, family: key, revision: 1, source: null });
      }
      this.db.prepare("INSERT INTO meta VALUES('schema','3')").run();
      });
    }
    if (['1', '2'].includes(this.db.prepare("SELECT value FROM meta WHERE key='schema'").get()?.value)) {
      this.db.prepare("UPDATE meta SET value='3' WHERE key='schema'").run();
    }
    this.initializeProfilePolicy();
    const notice = this.db.prepare("SELECT value FROM meta WHERE key='profile_notice'").get();
    this.warnings = notice ? [notice.value] : [];
  }
  initializeProfilePolicy() {
    if (this.db.prepare("SELECT value FROM meta WHERE key='profile_policy'").get()) return;
    this.transaction(() => {
      if (this.db.prepare("SELECT value FROM meta WHERE key='profile_policy'").get()) return;
      let adjusted = 0;
      const candidates = this.list().filter(e => e.pinned || (e.scope === 'global' && ['preference', 'profile'].includes(e.kind) && isCorePreference(e.text)))
        .sort((a, b) => Number(isCorePreference(b.text)) - Number(isCorePreference(a.text)));
      let count = 0, size = 0;
      for (const e of candidates) {
        const profile = e.scope === 'global' && ['preference', 'profile'].includes(e.kind) && isCorePreference(e.text);
        const lastChoice = this.db.prepare("SELECT action FROM audit WHERE fact_id IN (SELECT id FROM facts WHERE family=?) AND action IN ('pin','unpin') ORDER BY id DESC LIMIT 1").get(e.family);
        const optedOut = !e.pinned && lastChoice?.action === 'unpin';
        const keep = !optedOut && count < memoryLimits.coreEntries && size + projectionCost(e) <= memoryLimits.pinnedCharacters;
        if (keep) { count++; size += projectionCost(e); }
        if (!keep && !optedOut) adjusted++;
        this.db.prepare('UPDATE facts SET kind=?,pinned=?,revision=revision+1 WHERE id=?')
          .run(profile ? 'profile' : e.kind, keep ? 1 : 0, e.id);
        this.audit(e.id, keep ? 'profile_policy_pin' : 'profile_policy_overflow');
      }
      if (adjusted) this.db.prepare("INSERT OR REPLACE INTO meta VALUES('profile_notice',?)").run(`旧版有 ${adjusted} 条记忆超出常驻预算，已保留为按需召回。可在记忆页调整；内容没有删除。`);
      this.db.prepare("INSERT INTO meta VALUES('profile_policy','1')").run();
    });
  }
  assertPinCapacity(candidate, excludedId) {
    if (!candidate.pinned) return;
    const all = [...this.list().filter(e => e.pinned && e.id !== excludedId), candidate];
    if (all.length > memoryLimits.coreEntries) throw new Error(`最多常驻 ${memoryLimits.coreEntries} 条记忆。请先取消一条常驻，再重试；原有记忆未改动。`);
    if (all.reduce((n, e) => n + projectionCost(e), 0) > memoryLimits.pinnedCharacters) throw new Error('常驻内容已超出长度预算，请缩短内容或取消一条常驻后重试；原有记忆未改动。');
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  insert(e) {
    const strength = Number(e.strength ?? (e.pinned ? memoryStrength.pinned : memoryStrength.initial));
    this.db.prepare('INSERT INTO facts(id,text,kind,scope,pinned,created_at,updated_at,superseded_by,family,revision,source_json,scope_project,strength,last_used_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(e.id, e.text, e.kind, e.scope, Number(e.pinned), e.createdAt, e.updatedAt, null, e.family, e.revision, e.source ? JSON.stringify(e.source) : null, e.project || null, strength, e.lastUsedAt || null);
    this.db.prepare('INSERT INTO facts_fts(id,terms) VALUES(?,?)').run(e.id, words(aliases(e.text)).join(' '));
  }
  audit(key, action) { this.db.prepare('INSERT INTO audit(fact_id,action,at) VALUES(?,?,?)').run(key, action, new Date().toISOString()); }
  list({ all = false } = {}) { return this.db.prepare(`SELECT * FROM facts ${all ? '' : 'WHERE superseded_by IS NULL'} ORDER BY rowid`).all().map(decode); }
  get(key) { return decode(this.db.prepare('SELECT * FROM facts WHERE id=?').get(key)); }
  match(query) {
    const value = String(query || '').trim();
    if (!value) return [];
    const direct = this.get(value);
    if (direct && !direct.supersededBy) return [direct];
    return this.list().filter(e => normalize(e.text).includes(normalize(value)));
  }
  one(query) {
    const found = this.match(query);
    if (!found.length) throw new Error(`没有找到包含「${query}」的记忆。`);
    if (found.length > 1) throw new Error(`「${query}」匹配到 ${found.length} 条记忆，请指定其中一个 ID：\n${found.map(e => `• [${e.id}] ${e.text}`).join('\n')}`);
    return found[0];
  }
  source(source) {
    if (!source) return null;
    if (source.type === 'direct' && source.text) {
      const key = `s-${randomUUID()}`;
      this.db.prepare('INSERT INTO direct_sources VALUES(?,?)').run(key, source.text);
      return { type: 'direct', messageId: key, at: new Date().toISOString() };
    }
    if (source.type === 'session' && source.sessionId && source.messageId) return { type: 'session', sessionId: source.sessionId, messageId: source.messageId, ...(Number.isInteger(source.userTextLength) && source.userTextLength > 0 ? { userTextLength: source.userTextLength } : {}) };
    return null;
  }
  add(text, options = {}) { return this.transaction(() => {
    let meta = factMeta(text, options);
    // Same sentence under two projects is not the same memory; old data without project matches by name.
    const duplicate = this.list().find(e => e.text === text && e.scope === meta.scope && (e.project || null) === meta.project)
      || this.list().find(e => e.text === text && e.scope === meta.scope && !e.project && meta.project);
    if (duplicate) {
      meta = factMeta(text, { ...options, pinned: options.pinned ?? duplicate.pinned, project: meta.project ?? duplicate.project }, duplicate);
      const source = duplicate.source || this.source(options.source);
      this.assertPinCapacity({ ...duplicate, ...meta, source }, duplicate.id);
      if (source !== duplicate.source || meta.kind !== duplicate.kind || !!meta.pinned !== duplicate.pinned || (duplicate.project || null) !== meta.project) {
        this.db.prepare('UPDATE facts SET kind=?,pinned=?,source_json=?,scope_project=?,updated_at=?,revision=revision+1 WHERE id=?')
          .run(meta.kind, meta.pinned, source ? JSON.stringify(source) : null, meta.project, new Date().toISOString(), duplicate.id);
        this.audit(duplicate.id, 'confirm');
      }
      return this.get(duplicate.id);
    }
    const key = id(), now = new Date().toISOString();
    const entry = { id: key, text, ...meta, createdAt: now, updatedAt: now, family: key, revision: 1, source: this.source(options.source) };
    this.assertPinCapacity(entry);
    this.insert(entry);
    this.audit(key, 'remember'); return this.get(key);
  }); }
  update(query, text, options = {}) { return this.transaction(() => {
    const target = this.one(query);
    if (options.revision != null && target.revision !== options.revision) throw new Error('这条记忆已更新，请刷新后再修改。');
    const meta = factMeta(text, options, target);
    if (this.list().some(e => e.id !== target.id && e.text === text && e.scope === meta.scope && (e.project || null) === meta.project)) throw new Error('改后的内容和另一条记忆完全一样，没有改动。');
    if (text === target.text && meta.scope === target.scope && meta.kind === target.kind && (meta.project || null) === (target.project || null) && !!meta.pinned === target.pinned) return { entry: target, before: target.text };
    const key = id();
    const entry = { id: key, text, ...meta, family: target.family, revision: target.revision + 1,
      createdAt: target.createdAt, updatedAt: new Date().toISOString(), source: this.source(options.source),
      strength: target.strength, lastUsedAt: target.lastUsedAt };
    this.assertPinCapacity(entry, target.id);
    this.insert(entry);
    this.db.prepare('UPDATE facts SET superseded_by=? WHERE id=?').run(key, target.id);
    this.db.prepare('DELETE FROM facts_fts WHERE id=?').run(target.id);
    this.audit(key, 'update'); return { entry: this.get(key), before: target.text };
  }); }
  pin(query, pinned, revision) { return this.transaction(() => {
    const target = this.one(query);
    if (revision != null && target.revision !== revision) throw new Error('这条记忆已更新，请刷新后再修改。');
    this.assertPinCapacity({ ...target, pinned }, target.id);
    this.db.prepare('UPDATE facts SET pinned=?,revision=revision+1,updated_at=?,strength=MAX(strength,?) WHERE id=?').run(pinned ? 1 : 0, new Date().toISOString(), pinned ? memoryStrength.pinned : memoryStrength.floor, target.id);
    this.audit(target.id, pinned ? 'pin' : 'unpin');
    this.db.prepare("DELETE FROM meta WHERE key='profile_notice'").run();
    return this.get(target.id);
  }); }
  forget(query, revision) { return this.transaction(() => {
    const target = this.one(query);
    if (revision != null && target.revision !== revision) throw new Error('这条记忆已更新，请刷新后再删除。');
    for (const e of this.list({ all: true }).filter(e => e.family === target.family)) {
      if (e.source?.type === 'direct') this.db.prepare('DELETE FROM direct_sources WHERE id=?').run(e.source.messageId);
      this.db.prepare('DELETE FROM facts_fts WHERE id=?').run(e.id);
    }
    this.db.prepare('DELETE FROM facts WHERE family=?').run(target.family);
    this.audit(target.id, 'forget'); return target;
  }); }
  search(query, { scope, project, limit = 30 } = {}) {
    const text = aliases(query).slice(0, 4000), terms = words(text);
    const ranks = new Map();
    if (terms.length) for (const r of this.db.prepare('SELECT id,rank FROM facts_fts WHERE facts_fts MATCH ? ORDER BY rank LIMIT 200').all(terms.map(t => `"${t}"`).join(' OR '))) ranks.set(r.id, -r.rank);
    const needles = normalize(query).match(/[\p{L}\p{N}_]+/gu) || [];
    return this.list().reverse().filter(e => !scope || e.scope === scope || (project && e.project === project)).map(e => {
      const content = aliases(e.text), score = (ranks.get(e.id) || 0) + needles.reduce((n, term) => n + (content.includes(term) ? 10 : 0), 0);
      return { ...e, score };
    }).filter(e => !query.trim() || e.score > 0).sort((a, b) => b.score - a.score || (Date.parse(b.updatedAt || b.createdAt) || 0) - (Date.parse(a.updatedAt || a.createdAt) || 0)).slice(0, Math.max(1, limit));
  }
  recall(query, { limits = memoryLimits, scope, project, track = true } = {}) {
    const canonical = text => normalize(text).replace(/噗噗|普普/g, 'pupu');
    const normalized = canonical(query);
    const escaped = text => [...text].map(char => '.*+?^${}()|[]\\'.includes(char) ? '\\' + char : char).join('');
    const inScope = e => {
      if (e.scope === 'global') return true;
      // Current project wins: session id match counts, regardless of rename.
      if (project && e.project === project) return true;
      // Same-named projects can't be told apart by name: owned means not yours.
      if (project && e.project && e.project !== project) return false;
      if (scope && canonical(scope) === canonical(e.scope)) return true;
      const name = canonical(e.scope);
      if (normalized.trim() === name) return true;
      const term = escaped(name);
      const left = /^[a-z0-9_]/.test(name) ? '(?<![a-z0-9_])' : '';
      const right = /[a-z0-9_]$/.test(name) ? '(?![a-z0-9_])' : '';
      // The app's own name is unambiguous. Other project scopes need a project
      // cue, not a coincidental mention such as "a video on the web".
      if (name === 'pupu') return new RegExp(`${left}${term}${right}`, 'u').test(normalized);
      const cue = '(?:项目|工程|仓库|工作区|project|repo|workspace)';
      const gap = '[\\s:："\'「」【】\\[\\]]{0,8}';
      return new RegExp(`${cue}${gap}${left}${term}${right}|${left}${term}${right}${gap}${cue}`, 'u').test(normalized);
    };
    const latest = (a, b) => (Date.parse(b.updatedAt || b.createdAt) || 0) - (Date.parse(a.updatedAt || a.createdAt) || 0);
    const core = this.list().reverse().filter(e => inScope(e) && (e.pinned || (e.kind === 'preference' && e.scope === 'global')))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || latest(a, b));
    const now = Date.now();
    // Relevance is primary; strength only nudges within the same magnitude (max ±20%).
    const relevant = this.search(query, { limit: Number.MAX_SAFE_INTEGER }).filter(inScope)
      .map(e => ({ entry: e, weighted: e.score * (0.8 + 0.4 * strengthAt(e, now)) }))
      .sort((a, b) => b.weighted - a.weighted || latest(a.entry, b.entry))
      .map(item => item.entry);
    const result = [], used = [], seen = new Set(); let size = 0, coreSize = 0, coreCount = 0;
    const coreLimit = Math.min(limits.coreEntries ?? 4, Math.floor(limits.entries / 2));
    const fixed = core.filter(e => e.pinned);
    if (fixed.length > coreLimit || fixed.reduce((n, e) => n + projectionCost(e), 0) > Math.min(limits.pinnedCharacters, limits.characters)) throw new Error('MEMORY_PIN_BUDGET: 当前召回预算无法容纳已承诺的常驻记忆。');
    const push = (e, corePass) => {
      const entry = memoryProjection(e);
      const cost = projectionCost(e);
      if (seen.has(e.id) || result.length >= limits.entries || size + cost > limits.characters) return;
      if (corePass && (coreCount >= coreLimit || coreSize + cost > limits.pinnedCharacters)) return;
      if (corePass) { coreCount++; coreSize += cost; }
      seen.add(e.id); size += cost; result.push(entry); used.push(e.id);
    };
    for (const e of core) push(e, true);
    for (const e of relevant) push(e, false);
    if (track && used.length) this.touch(used, now);
    return result;
  }

  /** Counts as used only when actually in context: search hits outside budget don't score. */
  touch(ids, now = Date.now()) {
    const read = this.db.prepare('SELECT strength,last_used_at FROM facts WHERE id=?');
    const write = this.db.prepare('UPDATE facts SET strength=?,last_used_at=? WHERE id=?');
    const stamp = new Date(now).toISOString();
    for (const id of ids) {
      const row = read.get(id);
      if (!row) continue;
      const next = Math.min(1, strengthAt({ strength: row.strength, lastUsedAt: row.last_used_at }, now) + memoryStrength.gain);
      write.run(next, stamp, id);
    }
  }
  directSource(key) { return this.db.prepare('SELECT text FROM direct_sources WHERE id=?').get(key)?.text; }
  close() { this.db?.close(); }
}
