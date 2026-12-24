import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';
import { serverIdOfTool } from '../mcp-servers.mjs';

// One product registry owns tool grouping, settings and runtime switches. Future
// skill/MCP adapters register here instead of inventing another user-facing list.
//
// Built-in abilities live in this array; third-party MCP arrives via registerExternal().
// Outward there is one list and one set of switches.
export const abilities = [
  { id: 'memory', title: '长期记忆', description: '记住你的偏好，按话题回忆；关闭后停止召回和新增，已有记忆保留。', match: name => ['remember_fact', 'edit_memory', 'search_memory', 'read_memory'].includes(name), manage: 'memory' },
  { id: 'files', title: '文件与项目', description: '读取、查找和编辑你授权的文件夹。', match: name => name.startsWith('file_'), manage: 'permissions' },
  { id: 'commands', title: '命令与代码', description: '运行命令、验证代码和处理 Git 操作，执行时检查你的授权。', match: name => name === 'run_command', manage: 'permissions' },
  { id: 'network', title: '联网与搜索', description: '查天气、搜索信息和读取网页。', match: name => ['weather_query', 'web_read', 'web_search'].includes(name) },
  { id: 'desktop', title: '电脑与浏览器', description: '查看和操作应用、窗口与网页，用到时再申请权限。', match: name => name.startsWith('desktop_'), manage: 'permissions' },
  { id: 'codex', title: 'Codex 协作', description: '把工作交给 Codex，并接收协作结果；关闭后暂停新协作。', match: name => name.startsWith('codex_') || name === 'notify_codex' },
  // One install entry (add external ability) is enough; the admin tools need no row.
  // hidden only hides the row: the tools still reach the model and switches still work.
  { id: 'mcp', title: 'MCP 管理', description: '在对话里查看、安装和移除第三方 MCP；安装后可以在能力中心单独开关。', match: name => ['mcp_list', 'mcp_install', 'mcp_remove'].includes(name), hidden: true },
  { id: 'spaces', title: '空间', description: '导入和管理本地 H5 小应用（看板、报表、工具页）。只注册目录，不搬文件。', match: name => ['spaces_list', 'spaces_import', 'spaces_remove', 'shared_board'].includes(name) },
  { id: 'skills', title: 'Skill 管理', description: '查看、安装和移除你自己装的 Skill；装完在能力中心单独开关。', match: name => ['skill_list', 'skill_install', 'skill_remove'].includes(name), hidden: true },
  // A checklist is a working style, not an external ability, but it should be switchable:
  // useful in multi-step work, noise in small talk. report_task_state stays available when
  // off, so there is no reporting dead end.
  { id: 'plan', title: '任务清单', description: '多步任务时把步骤拆成清单，做完一条勾一条；关闭后不再拆步骤，改为一口气做完再汇报。', match: name => name === 'update_plan' },
  // Helper: another me sent out to do one concrete thing — not another persona.
  { id: 'helper', title: '分身',
    description: '遇到要翻很多文件、或者几件互不依赖的活时，分一个身出去做，只把结论带回来；关闭后所有活都在主对话里做。',
    match: name => name === 'spawn_helper' },
  // A dream is not a tool but a timed event, so match never fires.
  // It still needs a switch: users who do not want it should be able to turn it off.
  { id: 'dream', title: '做梦', description: '每天你停下来之后，把这一天理一遍；第二天早上你还没开口，先把昨天放在那儿。关闭后不再生成。', match: () => false },
  { id: 'scheduler', title: '定时提醒与任务', description: '安排提醒和自动任务；关闭期间不执行，重新开启后检查到期任务。', match: name => ['current_time', 'schedule_task', 'list_tasks', 'cancel_task'].includes(name), manage: 'tasks' },
  // Live is a mode, not a tool, so match never fires. It still needs a switch:
  // turning it off stops screen capture and microphone listening.
  { id: 'live', title: '实时协助（Live）', description: '边听边看屏幕，实时语音或文字交流、指向界面并操作电脑；关闭后不采集屏幕也不监听麦克风。', match: () => false, manage: 'permissions' },
];

/// Ids of built-in abilities. Built-in cannot be deleted, external can — this set tells them apart.
export const builtinIds = new Set(abilities.map(item => item.id));

/// Find which ability a tool belongs to. `external` are the third-party MCP tools.
/// Order matters: explicit abilityId, then the MCP prefix, then built-in rules —
/// so an MCP tool whose name collides with a built-in prefix still resolves right.
export const abilityForTool = (tool, external = []) => {
  if (tool.abilityId) {
    const hit = [...abilities, ...external].find(item => item.id === tool.abilityId);
    if (hit) return hit;
  }
  const serverId = serverIdOfTool(tool.name);
  if (serverId) return external.find(item => item.serverId === serverId) || null;
  return abilities.find(item => item.match(tool.name));
};

export class AbilityCenter {
  constructor(root, unsupported = new Set()) {
    this.unsupported = unsupported;
    this.path = join(root, 'abilities.json');
    this.state = { revision: 0, disabled: [] };
    this.queue = Promise.resolve();
    this.external = [];   // [{ id: 'mcp:github', serverId: 'github', title, description }]
  }

  async init() {
    const saved = await readJson(this.path, this.state, { recover: true });
    if (!Number.isSafeInteger(saved.revision) || saved.revision < 0 || !Array.isArray(saved.disabled) || saved.disabled.some(id => typeof id !== 'string')) throw Error('ABILITY_STATE_INVALID');
    this.state = saved;
  }

  /// Called when the external list changes: swap the in-memory list only, leave
  /// switches alone — an MCP the user turned off stays off after reconnect.
  ///
  /// Every entry carries kind ('mcp' or 'skill') for the UI label; grouping
  /// does not use it — MCP and skills both live under installed abilities.
  registerExternal(list) {
    this.external = Array.isArray(list)
      ? list.filter(item => item && typeof item.id === 'string')
        .map(item => ({ ...item, kind: item.kind === 'skill' ? 'skill' : 'mcp' }))
      : [];
  }

  enabled(id) { return !this.unsupported.has(id) && !this.state.disabled.includes(id); }

  abilityFor(tool) { return abilityForTool(tool, this.external); }

  list({ pendingTasks = 0, modelConfigured = false, authorizedFolders = 0, desktopAvailable = false, external = [] } = {}) {
    const externalItems = (external.length ? external : this.external).map(item => {
      const enabled = this.enabled(item.id);
      return {
        id: item.id,
        title: item.title,
        description: item.description || '',
        enabled,
        status: !enabled ? '已关闭' : item.error ? item.error : item.kind === 'skill' ? '已开启' : item.status === 'ready' ? `已连接 · ${item.tools?.length ?? 0} 个工具` : '待连接',
        // Source is a weak label: users needn't know MCP from skill, but must tell two installs apart.
        // But with two installed you still need to tell them apart.
        source: item.kind === 'skill' ? 'Skill' : 'MCP',
        removable: true,
        serverId: item.serverId,
        toolCount: item.tools?.length ?? null,
        error: item.error ?? null,
        impact: '关闭后停止向模型提供这些工具；连接配置会保留，可以再打开。',
      };
    });
    // hidden groups stay off the list: they are how to install, not what it does —
    // but the tools still reach the model, or installing in chat would break.
    const builtinItems = abilities.filter(item => !item.hidden && !this.unsupported.has(item.id)).map(({ match, hidden, ...item }) => {
      const enabled = this.enabled(item.id);
      const status = !enabled ? '已关闭' : item.id === 'files' && !authorizedFolders ? '待授权文件夹' : item.id === 'desktop' && !desktopAvailable ? '待连接' : !modelConfigured ? '待连接模型' : '已开启 · 使用时检查权限';
      return { ...item, enabled, status, source: 'Pupu 内置', removable: false, impact: item.id === 'scheduler' ? `关闭后暂停 ${pendingTasks} 项待执行任务。重新开启后会按原调度规则检查过期任务。` : '关闭后停止提供这项能力，已有数据、配置和授权会保留。' };
    });
    return { revision: this.state.revision, pendingTasks, items: [...externalItems, ...builtinItems] };
  }

  /// New external abilities start off: installing is not the same as putting dozens
  /// of tools into context. Not via set() — that is a user action needing a revision
  /// and confirmation. At install time the user decided nothing, so the system stores off.
  markDisabledByDefault(id) {
    this.queue = this.queue.catch(() => {}).then(() => this.disableNew(id));
    return this.queue;
  }

  async disableNew(id) {
    if (this.state.disabled.includes(id)) return;
    const next = { revision: this.state.revision + 1, disabled: [...this.state.disabled, id] };
    await writeJson(this.path, next); this.state = next;
  }

  set({ id, enabled, revision, confirmImpact = false }, { busy = false } = {}) {
    this.changing = (this.changing || 0) + 1;
    const run = this.queue.catch(() => {}).then(async () => {
      const known = builtinIds.has(id) || this.external.some(item => item.id === id);
      if (!known || this.unsupported.has(id) || typeof enabled !== 'boolean') throw Error('ABILITY_INVALID');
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
    return tools.filter(tool => { const ability = this.abilityFor(tool); return !ability || this.enabled(ability.id); }).map(tool => {
      const execute = tool.execute, ability = this.abilityFor(tool);
      if (!ability) return tool;
      return { ...tool, execute: (...args) => {
        if (!this.enabled(ability.id)) throw Error(`ABILITY_DISABLED: ${ability.title}已关闭，请在能力中心开启。`);
        return execute(...args);
      } };
    });
  }
}
