import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';
import { serverIdOfTool } from '../mcp-servers.mjs';

// One product registry owns tool grouping, settings and runtime switches. Future
// skill/MCP adapters register here instead of inventing another user-facing list.
//
// 内置能力是这个数组；第三方 MCP 走 registerExternal() 动态进来，
// 但对外只有一份清单、一套开关——用户不需要知道哪个是内置的。
export const abilities = [
  { id: 'memory', title: '长期记忆', description: '记住你的偏好，按话题回忆；关闭后停止召回和新增，已有记忆保留。', match: name => ['remember_fact', 'edit_memory', 'search_memory', 'read_memory'].includes(name), manage: 'memory' },
  { id: 'files', title: '文件与项目', description: '读取、查找和编辑你授权的文件夹。', match: name => name.startsWith('file_'), manage: 'permissions' },
  { id: 'commands', title: '命令与代码', description: '运行命令、验证代码和处理 Git 操作，执行时检查你的授权。', match: name => name === 'run_command', manage: 'permissions' },
  { id: 'network', title: '联网与搜索', description: '查天气、搜索信息和读取网页。', match: name => ['weather_query', 'web_read', 'web_search'].includes(name) },
  { id: 'desktop', title: '电脑与浏览器', description: '查看和操作应用、窗口与网页，用到时再申请权限。', match: name => name.startsWith('desktop_'), manage: 'permissions' },
  { id: 'codex', title: 'Codex 协作', description: '把工作交给 Codex，并接收协作结果；关闭后暂停新协作。', match: name => name.startsWith('codex_') || name === 'notify_codex' },
  // 装东西的入口有一个就够了（「添加外部能力」），管理工具本身不该占一行。
  // hidden 只影响列表展示：工具照常提供给模型，开关状态也照常生效。
  { id: 'mcp', title: 'MCP 管理', description: '在对话里查看、安装和移除第三方 MCP；安装后可以在能力中心单独开关。', match: name => ['mcp_list', 'mcp_install', 'mcp_remove'].includes(name), hidden: true },
  { id: 'spaces', title: '空间', description: '导入和管理本地 H5 小应用（看板、报表、工具页）。只注册目录，不搬文件。', match: name => ['spaces_list', 'spaces_import', 'spaces_remove'].includes(name) },
  { id: 'skills', title: 'Skill 管理', description: '查看、安装和移除你自己装的 Skill；装完在能力中心单独开关。', match: name => ['skill_list', 'skill_install', 'skill_remove'].includes(name), hidden: true },
  // 清单是工作方式而不是外部能力，但用户应该能关掉它：多步任务里它确实有用，
  // 闲聊或一问一答的时候它只是噪音。关闭后 report_task_state 仍然可用（它不属于这里），
  // 所以不会出现“没法声明状态”的死角。
  { id: 'plan', title: '任务清单', description: '多步任务时把步骤拆成清单，做完一条勾一条；关闭后不再拆步骤，改为一口气做完再汇报。', match: name => name === 'update_plan' },
  // 分身：我自己分出去做一件具体事情的另一个我，不是另一个角色。
  { id: 'helper', title: '分身',
    description: '遇到要翻很多文件、或者几件互不依赖的活时，分一个身出去做，只把结论带回来；关闭后所有活都在主对话里做。',
    match: name => name === 'spawn_helper' },
  // 梦不是一个工具，是时间到了自己发生的事，所以 match 永远不命中。
  // 但它需要一个开关：不想要的人应该能彻底关掉，而不是只能忍着。
  { id: 'dream', title: '做梦', description: '每天你停下来之后，把这一天理一遍；第二天早上你还没开口，先把昨天放在那儿。关闭后不再生成。', match: () => false },
  { id: 'scheduler', title: '定时提醒与任务', description: '安排提醒和自动任务；关闭期间不执行，重新开启后检查到期任务。', match: name => ['current_time', 'schedule_task', 'list_tasks', 'cancel_task'].includes(name), manage: 'tasks' },
];

/// 内置能力的 id 集合。内置不可删除，外部可删除——这个区别就靠它判断。
export const builtinIds = new Set(abilities.map(item => item.id));

/// 找出一个工具归属的能力。external 是第三方 MCP 注册进来的那批。
/// 顺序要紧：先看显式声明的 abilityId，再看 MCP 前缀，最后才按内置规则匹配，
/// 免得某个 MCP 工具名恰好撞上内置的前缀。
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

  /// 第三方列表变化时调一次。只换内存里的清单，不动开关状态——
  /// 用户之前关掉的那个 MCP，重连之后仍然是关的。
  ///
  /// 每一项必须带 kind（'mcp' 或 'skill'）：界面上那行小字靠它区分，
  /// 但分组不靠它——MCP 和 Skill 都归在「你安装的能力」里。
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
        status: !enabled ? '已关闭' : item.error ? item.error : item.status === 'ready' ? `已连接 · ${item.tools?.length ?? 0} 个工具` : '待连接',
        // 来源只做弱标签：用户不需要知道 MCP 和 Skill 的区别，
        // 但装了两个东西总得能分清哪个是哪个。
        source: item.kind === 'skill' ? 'Skill' : 'MCP',
        removable: true,
        serverId: item.serverId,
        toolCount: item.tools?.length ?? null,
        error: item.error ?? null,
        impact: '关闭后停止向模型提供这些工具；连接配置会保留，可以再打开。',
      };
    });
    // hidden 的组不出现在列表里：它们是「怎么装」，不是「能做什么」。
    // 但工具本身照常给模型，否则对话里就装不了东西了。
    const builtinItems = abilities.filter(item => !item.hidden && !this.unsupported.has(item.id)).map(({ match, hidden, ...item }) => {
      const enabled = this.enabled(item.id);
      const status = !enabled ? '已关闭' : item.id === 'files' && !authorizedFolders ? '待授权文件夹' : item.id === 'desktop' && !desktopAvailable ? '待连接' : !modelConfigured ? '待连接模型' : '已开启 · 使用时检查权限';
      return { ...item, enabled, status, source: 'Pupu 内置', removable: false, impact: item.id === 'scheduler' ? `关闭后暂停 ${pendingTasks} 项待执行任务。重新开启后会按原调度规则检查过期任务。` : '关闭后停止提供这项能力，已有数据、配置和授权会保留。' };
    });
    return { revision: this.state.revision, pendingTasks, items: [...externalItems, ...builtinItems] };
  }

  /// 新装的外部能力默认是关的：装完不等于立刻把几十个工具塞进上下文。
  /// 这里不走 set()，因为那是用户操作、需要 revision 和二次确认；
  /// 装的那一刻用户还没做任何决定，所以由系统静默置为关闭。
  async markDisabledByDefault(id) {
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
