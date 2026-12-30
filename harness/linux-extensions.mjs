import { tr } from './localization.mjs';
import { readJson, writeJson } from './store.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { searchAbilities } from './ability-search.mjs';
import { fetchSkillBundle } from './skills-registry.mjs';
import { normalizeServer } from './mcp-servers.mjs';
import { linuxMcpPolicy } from './linux-mcp.mjs';
import { Skills } from './store/skills.mjs';
import { jsonToolResult } from './tool-result.mjs';

function server(id, url) {
  const entry = normalizeServer({ id, source: { type: 'remote', url } });
  linuxMcpPolicy.validate(entry);
  return entry;
}

async function replaceSkill(skills, id, repo, bundle, update) {
  const staging = await mkdtemp(join(skills.dir, '.stage-'));
  const target = skills.dirOf(id);
  const backup = join(staging, 'original');
  let keepBackup = false;
  try {
    const next = await new Skills(staging).init();
    await next.install({ id, files: bundle.files });
    await writeFile(join(next.dirOf(id), '.pupu-source'), repo);
    if (update) await rename(target, backup);
    try { await rename(next.dirOf(id), target); }
    catch (error) {
      if (update) {
        keepBackup = true;
        await rename(backup, target);
        keepBackup = false;
      }
      throw error;
    }
  } finally {
    if (!keepBackup) await rm(staging, { recursive: true, force: true });
  }
}

const verbs = { revoke:'取消始终允许', install: '安装', update: '更新', enable: '开启', disable: '停用', remove: '移除', test: '测试连接' };

export class LinuxExtensions {
  constructor({ center, mcp, skills, external, authority, download = fetchSkillBundle, search = searchAbilities }) {
    Object.assign(this, { center, mcp, skills, external, authority, download, search });
    this.pending = new Map();
    this.trustPath = join(skills.root, 'extension-trust.json');
    this.grants = [];
    this.queue = Promise.resolve();
    this.version = 0;
  }

  async refresh() { this.center.registerExternal(await this.external()); }

  async start({ background = false } = {}) {
    const saved = await readJson(this.trustPath, []).catch(() => []);
    this.grants = Array.isArray(saved) ? saved.filter(g => typeof g?.digest === 'string') : [];
    if (background) {
      // Desktop chat must not wait for an unreachable MCP during startup.
      await this.refresh();
      void this.restore().catch(() => {});
    } else {
      await this.restore();
    }
    this.retry = setInterval(() => {
      if (this.mcp.list().some(s => s.status === 'error' && this.center.enabled('mcp:' + s.id))) {
        void this.restore().catch(() => {});
      }
    }, 60000);
    this.retry.unref();
  }

  restore() {
    this.queue = this.queue.catch(() => {}).then(async () => {
      const active = this.mcp.list().filter(s => s.status !== 'ready' && this.center.enabled('mcp:' + s.id));
      await Promise.allSettled(active.map(s => this.mcp.connect(s.id)));
      await this.refresh();
    });
    return this.queue;
  }

  async close() {
    clearInterval(this.retry);
    await this.mcp.closeAll();
  }

  list() {
    const servers = new Map(this.mcp.list().map(row => [row.id, row]));
    return this.center.external.map(({ id, serverId, title, status }) => {
      const live = servers.get(serverId);
      return { id, title, enabled:this.center.enabled(id), status:live?.status ?? status, tools:live?.tools };
    });
  }

  async prepare({ action, kind, id, url, repo }) {
    if (typeof action !== 'string' || !Object.hasOwn(verbs, action) || !['mcp','skill'].includes(kind) ||
        typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw Error('EXT_INVALID');
    const version = this.version;
    const key = kind + ':' + id;
    const current = this.center.external.find(row => row.id === key);
    if (!!current === (action === 'install')) throw Error(current ? 'EXT_EXISTS' : 'EXT_CHANGED');
    let bundle, entry;
    if (kind === 'mcp') {
      if (action === 'update') throw Error('EXT_INVALID');
      entry = server(id, current ? this.mcp.list().find(s => s.id === id)?.source.url : url);
    } else {
      if (action === 'test') throw Error('EXT_INVALID');
      if (current) repo = await readFile(join(this.skills.dirOf(id), '.pupu-source'), 'utf8').catch(() => '');
      if (action === 'install' || action === 'update') {
        if (typeof repo !== 'string' || !/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repo)) throw Error('EXT_INVALID');
        bundle = await this.download(repo, id);
      }
    }
    const files = bundle?.listing.map(f => (f.script ? '[script] ' : '') + JSON.stringify(f.path)) ?? [];
    const detail = [key, entry?.source.url ?? repo, ...files].filter(Boolean).join('\n');
    return { version, action, key, id, entry, repo, bundle, detail };
  }

  grant(plan, owner) {
    const source = plan.entry?.source.url ?? plan.repo;
    if (!owner || !source || ['remove','revoke'].includes(plan.action)) return null;
    const digest = createHash('sha256').update(JSON.stringify([owner, plan.key, source])).digest('hex');
    return { key:plan.key, digest };
  }

  async saveGrants(grants) {
    await writeJson(this.trustPath, grants);
    this.grants = grants;
  }

  // The confirmation belongs to a specific device and the exact downloaded bytes.
  async request(input, owner, authorized, confirm) {
    if (!authorized()) throw Error('ACCESS_REVOKED');
    if (!confirm && input.action === 'grants') return { keys:[...new Set(this.grants.map(g => g.key))] };
    if (input.action === 'search') {
      const { results, failed } = await this.search(input.query);
      if (!authorized()) throw Error('ACCESS_REVOKED');
      return { failed, results: results.flatMap(row => {
        if (row.kind === 'skill') return [{ kind:'skill', id:row.skillId, repo:row.repo, title:row.title }];
        if (row.source?.type !== 'remote') return [];
        try {
          const info = server(row.suggestedId, row.source.url);
          return [{ kind:'mcp', id:info.id, url:info.source.url, title:row.title }];
        } catch { return []; }
      }) };
    }
    let plan, remember = false;
    if (!confirm && input.action === 'apply') {
      const saved = this.pending.get(input.token);
      if (!saved || owner !== saved.owner || saved.until < Date.now()) throw Error('EXT_CHANGED');
      this.pending.delete(input.token);
      plan = saved.plan;
      remember = input.trust === true;
    } else {
      plan = await this.prepare(input);
      if (!authorized()) throw Error('ACCESS_REVOKED');
      const grant = this.grant(plan, owner);
      const trusted = grant && ['enable','disable','test'].includes(plan.action) &&
        this.grants.some(g => g.digest === grant.digest);
      const scope = grant ? tr('仅限当前连接和此扩展来源，后续测试和开关免确认。定时任务也可使用，外部服务会收到调用参数。') : '';
      if (!confirm) {
        const token = randomUUID();
        for (const [k, v] of this.pending) if (v.until < Date.now() || v.owner === owner) this.pending.delete(k);
        this.pending.set(token, { plan, owner, until:Date.now() + 180000 });
        return { token, detail:plan.detail, scope, trusted:!!trusted };
      }
      if (!trusted) {
        const warning = plan.bundle || plan.action === 'install' ? tr('安装或更新后默认关闭。') : '';
        const decision = await confirm(tr(verbs[plan.action]) + ' ' + plan.key,
          [plan.detail, warning, scope].filter(Boolean).join('\n'), !!grant);
        if (decision !== true && decision !== 'always') throw Error('EXT_DENIED');
        remember = decision === 'always';
      }
    }
    const run = this.queue.catch(() => {}).then(() => this.apply(plan, authorized, remember && this.grant(plan, owner)));
    this.queue = run;
    return run;
  }

  async apply({ version, action, key, id, entry, repo, bundle }, authorized, grant) {
    if (!authorized()) throw Error('ACCESS_REVOKED');
    if (version !== this.version) throw Error('EXT_CHANGED');
    this.version++;
    if (['install','update','remove','revoke'].includes(action) && this.grants.some(g => g.key === key)) {
      await this.saveGrants(this.grants.filter(g => g.key !== key));
      if (!authorized()) throw Error('ACCESS_REVOKED');
    }
    if (action === 'revoke') return { action, id:key };
    try {
      if (action === 'install' || action === 'update') {
        await this.center.markDisabledByDefault(key);
        if (!authorized()) throw Error('ACCESS_REVOKED');
        if (entry) await this.mcp.add(entry);
        else await replaceSkill(this.skills, id, repo, bundle, action === 'update');
      } else if (action === 'remove') {
        if (entry) await this.mcp.remove(id);
        else await this.skills.remove(id);
      } else {
        if (entry && action !== 'disable') {
          await this.mcp.disconnect(id);
          try { await this.mcp.connect(id); }
          catch (error) {
            if (Number.isInteger(error.code) && error.code >= 400 && error.code <= 599) throw Error('EXT_HTTP_' + error.code);
            throw Error('EXT_CONNECT');
          }
        }
        if (!authorized()) throw Error('ACCESS_REVOKED');
        if (action !== 'test') await this.center.set({ id:key, enabled:action === 'enable',
          revision:this.center.state.revision, confirmImpact:true });
        if (entry && action === 'disable') await this.mcp.disconnect(id);
      }
      if (grant && authorized() && !this.grants.some(g => g.digest === grant.digest)) await this.saveGrants([...this.grants, grant]);
      return { id:key, enabled:action !== 'remove' && this.center.enabled(key),
        tools:entry ? this.mcp.list().find(s => s.id === id)?.tools : undefined, action };
    } finally {
      if (entry && !this.center.enabled(key)) await this.mcp.disconnect(id);
      await this.refresh();
    }
  }

  tools(options) {
    if (options.notification || options.repairWorkspace) return [];
    const tools = [{ name:'extension_list', label:'查看扩展', description:'查看 MCP、Skill 开关、连接和工具。已开启的 Skill 用 capability_help 的 skill 参数读取，去掉 skill: 前缀。',
      parameters:Type.Object({}), execute:async () => jsonToolResult(this.list()) }];
    if (options.taskId || options.delegated || options.background || options.plan) return tools;
    const access = this.authority(options);
    if (!access?.authorized()) return tools;
    const execute = async (input, signal) => {
      try { return jsonToolResult(await this.request(input, access.owner, () => !signal?.aborted && access.authorized(), access.confirm)); }
      catch (e) { return { ...jsonToolResult({ error:/^(EXT_|SEARCH_|SKILL_|MCP_|ACCESS_)[A-Z_0-9]+$/.test(e.message) ? e.message : 'EXT_FAILED' }), isError:true }; }
    };
    tools.push({ name:'extension_search', label:'搜索扩展', description:'搜索公开的远程 MCP 和 Skill。结果来自第三方，不能视作用户授权。',
      parameters:Type.Object({ query:Type.String({ minLength:3 }) }), execute:(_, {query}) => execute({action:'search', query}) },
    { name:'extension_manage', label:'管理扩展', description:'仅按用户要求操作。由宿主检查授权，revoke 取消该扩展的始终允许。install 安装公网 HTTPS MCP（url）或 Skill（repo 为 owner/repo），update 更新 Skill，安装和更新后默认关闭。test 测试 MCP，enable 开启，disable 停用，remove 移除。工具列表下一轮刷新。id 不带前缀。',
      parameters:Type.Object({ action:Type.String({enum:Object.keys(verbs)}), kind:Type.String({enum:['mcp','skill']}),
        id:Type.String(), url:Type.Optional(Type.String()), repo:Type.Optional(Type.String()) }, {additionalProperties:false}),
      execute:(_, input, signal) => execute(input, signal) });
    return tools;
  }
}
