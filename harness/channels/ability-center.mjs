import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';

// One product registry owns tool grouping, settings and runtime switches. Future
// skill/MCP adapters register here instead of inventing another user-facing list.
export const abilities = [
  { id: 'memory', title: '长期记忆', description: '记住你的偏好，按话题回忆；关闭后停止召回和新增，已有记忆保留。', match: name => ['remember_fact', 'edit_memory', 'search_memory', 'read_memory'].includes(name), manage: 'memory' },
  { id: 'files', title: '文件与项目', description: '读取、查找和编辑你授权的文件夹。', match: name => name.startsWith('file_'), manage: 'permissions' },
  { id: 'commands', title: '命令与代码', description: '运行命令、验证代码和处理 Git 操作，执行时检查你的授权。', match: name => name === 'run_command', manage: 'permissions' },
  { id: 'network', title: '联网与搜索', description: '查天气、搜索信息和读取网页。', match: name => ['weather_query', 'web_read', 'web_search'].includes(name) },
  { id: 'desktop', title: '电脑与浏览器', description: '查看和操作应用、窗口与网页，用到时再申请权限。', match: name => name.startsWith('desktop_'), manage: 'permissions' },
  { id: 'codex', title: 'Codex 协作', description: '把工作交给 Codex，并接收协作结果；关闭后暂停新协作。', match: name => name.startsWith('codex_') || name === 'notify_codex' },
  { id: 'scheduler', title: '定时提醒与任务', description: '安排提醒和自动任务；关闭期间不执行，重新开启后检查到期任务。', match: name => ['current_time', 'schedule_task', 'list_tasks', 'cancel_task'].includes(name), manage: 'tasks' },
];
export const abilityForTool = tool => abilities.find(item => item.id === tool.abilityId) || abilities.find(item => item.match(tool.name));
export class AbilityCenter {
  constructor(root) { this.path = join(root, 'abilities.json'); this.state = { revision: 0, disabled: [] }; this.queue = Promise.resolve(); }
  async init() {
    const saved = await readJson(this.path, this.state, { recover: true });
    if (!Number.isSafeInteger(saved.revision) || saved.revision < 0 || !Array.isArray(saved.disabled) || saved.disabled.some(id => typeof id !== 'string')) throw Error('ABILITY_STATE_INVALID');
    this.state = saved;
  }
  enabled(id) { return !this.state.disabled.includes(id); }
  list({ pendingTasks = 0, modelConfigured = false, authorizedFolders = 0, desktopAvailable = false } = {}) {
    return { revision: this.state.revision, pendingTasks, items: abilities.map(({ match, ...item }) => {
      const enabled = this.enabled(item.id);
      const status = !enabled ? '已关闭' : item.id === 'files' && !authorizedFolders ? '待授权文件夹' : item.id === 'desktop' && !desktopAvailable ? '待连接' : !modelConfigured ? '待连接模型' : '已开启 · 使用时检查权限';
      return { ...item, enabled, status, source: 'Pupu 内置', impact: item.id === 'scheduler' ? `关闭后暂停 ${pendingTasks} 项待执行任务。重新开启后会按原调度规则检查过期任务。` : '关闭后停止提供这项能力，已有数据、配置和授权会保留。' };
    }) };
  }
  set({ id, enabled, revision, confirmImpact = false }, { busy = false } = {}) {
    this.changing = (this.changing || 0) + 1;
    const run = this.queue.catch(() => {}).then(async () => {
      if (!abilities.some(item => item.id === id) || typeof enabled !== 'boolean') throw Error('ABILITY_INVALID');
      if (revision !== this.state.revision) throw Error('ABILITY_STATE_CHANGED');
      if (this.enabled(id) === enabled) return;
      if (typeof busy === 'function' ? busy() : busy) throw Error('ABILITY_BUSY');
      if (!enabled && !confirmImpact) throw Error('ABILITY_CONFIRM_REQUIRED');
      const disabled = this.state.disabled.filter(value => value !== id);
      if (!enabled) disabled.push(id);
      const next = { revision: this.state.revision + 1, disabled };
      await writeJson(this.path, next); this.state = next;
    });
    this.queue = run.finally(() => { this.changing--; }); return this.queue;
  }
  tools(tools) {
    return tools.filter(tool => { const ability = abilityForTool(tool); return !ability || this.enabled(ability.id); }).map(tool => {
      const execute = tool.execute, ability = abilityForTool(tool);
      if (!ability) return tool;
      return { ...tool, execute: (...args) => {
        if (!this.enabled(ability.id)) throw Error(`ABILITY_DISABLED: ${ability.title}已关闭，请在能力中心开启。`);
        return execute(...args);
      } };
    });
  }
}
