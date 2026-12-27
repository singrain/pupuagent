import { tr, canonicalAction, currentLocale } from '../localization.mjs';
import { capabilityText } from '../tool/capabilities.mjs';
import { declaredModelLimits } from '../model-limits.mjs';
import { API_STYLES, apiStyleForUrl, apiStyleFromText, modelEndpoint, modelErrorCode } from '../api-style.mjs';
import { serviceAccount } from '../model-profiles.mjs';
import { recordFailure } from '../failure-log.mjs';

const providers = [
  { id: 'deepseek', names: /deepseek|深度求索/i },
  { id: 'openai', names: /openai|chatgpt/i },
  { id: 'anthropic', names: /anthropic|claude/i },
  { id: 'google', names: /google|gemini|谷歌/i },
  { id: 'openrouter', names: /openrouter/i },
];
const setupCommand = /^(?:我想|我要|帮我)?(?:设置|配置|更换|切换|连接)(?:一下)?(?:大模型|模型|服务)[！!。\s]*$/;
// Declared capacity is a power-user entry, so it stays a chat command instead of
// taking a slot in the fixed quick-action row.
const CAPACITY_VIEW = /^(?:查看容量|我的容量|容量)[？?。]*$/;
const CAPACITY_SET = /^设置容量\s*[:：]?\s*(\d{4,})\s*(?:[,，\s]+\s*(\d{2,6}))?[？?。]*$/;
const CAPACITY_CLEAR = /^(?:清除容量|删除容量|取消容量)[？?。]*$/;
// Only standalone identity questions are shortcuts. Mentions inside a task,
// quotation or follow-up must reach the model with their full context.
const capabilityQuestion = /^(?:我的能力|你的能力|你能做什么|你有什么能力|当前模型|当前配置|(?:你|你现在|你目前|你当前)?(?:用的|使用的|用|使用|是)?(?:什么|哪个|哪种)(?:模型|框架|harness)|(?:你|你现在|你目前|你当前)(?:的)?(?:模型|框架|harness)(?:是|用的|使用的)?(?:什么|哪个|哪种)|what harness and model do you use)[？?！!。\s]*$/i;
const TUNING_KEYS = ['contextWindow', 'maxTokens', 'modelMaxOutput'];
// Capacity is scoped to one provider, endpoint and model; never carry it to another service.
const tuningOf = config => Object.fromEntries(TUNING_KEYS.filter(key => config?.[key] != null).map(key => [key, config[key]]));

export function friendlyError(error) {
  const message = String(error?.message || '');
  // Status is the durable signal; the text is a fallback for wrapped errors that lost it.
  const status = Number(error?.status) || 0;
  if (/MODEL_RESPONSE_TIMEOUT/.test(message)) return tr("等待模型响应超时了，这次请求已停止；这不代表网络断开。已完成的操作会保留，重试时请只继续剩余步骤。");
  if (/REQUEST_ABORTED|Request aborted/i.test(message)) return tr("这次请求已停止。已完成的操作会保留。");
  // Two failures, two messages:
  //
  // RESPONSE_TRUNCATED is max_tokens cut (stopReason length) — retry or split;
  // CONTEXT_RECOVERY_FAILED is really too big after compaction.
  //
  // Merging them said conversation too long for a one-off truncation.
  if (/RESPONSE_TRUNCATED/.test(message)) return tr("这次回答写一半被截断了，不是对话太长。重试一次就行；如果一直这样，把任务拆小一点再给我。");
  if (/CONTEXT_RECOVERY_FAILED/.test(message)) return tr("这个对话已经装不下了，压缩也没能成功。可以新建对话（长期记忆仍会保留），或换个窗口更大的模型。");
  if (/EMPTY_RESPONSE/.test(message)) return tr("这次模型没有返回有效内容，请重试。");
  // Two entries colliding (foreground running, channel message arriving): it is busy, not the network.
  if (/ENGINE_BUSY/.test(message)) return tr("我这边上一件事还没说完，等它收尾再说这条。");
  if (status === 402 || /402|insufficient.?balance/i.test(message)) return tr("这个账户的余额不够了，充值后就能继续用；重试不会恢复。也可以说「更换模型」。");
  if (modelErrorCode(error) === 'MODEL_PROTOCOL') return tr('接口与协议不匹配，请检查地址和协议。');
  if (/401|403|api.?key|authentication|unauthorized/i.test(message)) return tr("密钥没有通过验证。可以再交给我一次，或说「取消设置」。");
  if (/404|not.found|MODEL_NOT_FOUND/i.test(message)) return tr("没有找到这个模型。检查一下模型名称和服务地址，再说「更换模型」重新设置。");
  if (status === 429 || /429|rate.limit|quota/i.test(message)) return tr("服务暂时限流或额度不足。稍后再试，或者说「更换模型」。");
  // Include the status code: a 502 and a timeout are not the same cannot connect.
  if (status) return tr("这次没连上，可能是网络或服务暂时不可用。可以重试，或说「更换模型」。（HTTP {0}）", [status]);
  return tr("这次没连上，可能是网络或服务暂时不可用。可以重试，或说「更换模型」。");
}
export class Companion {
  constructor(store, engine) { this.store = store; this.engine = engine; this.stage = null; this.pending = null; this.key = ''; }
  get suggestions() {
    if (this.stage === 'key' || this.stage === 'url') return ['取消设置'];
    if (this.stage === 'model' || this.stage === 'api') return ['有哪些模型', '取消设置'];
    if (this.stage === 'provider' || !this.store.config) return ['DeepSeek', 'OpenAI', '自定义服务'];
    if (this.store.hostPlatform === 'windows') return ['设置模型'];
    return ['计划', '三思', '休息一下', '查看记忆', '授权文件夹', '查看任务', '设置模型', '我的能力', '取消文件授权'];
  }
  view(text, extra = {}) {
    if (this.store.memoryWarnings?.length) {
      text += '\n' + this.store.memoryWarnings.join('\n');
      this.store.memoryWarnings = [];
    }
    if (this.store.recoveries?.length) {
      text += tr("\n检测到本地数据损坏，已从上一份有效备份恢复部分数据。损坏原件已保留，最近一次改动可能需要重新确认。");
      this.store.recoveries = [];
    }
    return { text, mood: 'listen', labelKey: this.stage ? '连接中' : this.store.config && this.key ? '陪着你' : '待连接', label: this.stage ? tr("连接中") : this.store.config && this.key ? tr("陪着你") : tr("待连接"),
      suggestions: this.suggestions,
      sensitive: this.stage === 'key', stage: this.stage, configured: !!(this.store.config && this.key), ...extra };
  }
  startSetup() {
    this.stage = 'provider';
    this.pending = {};
    if (this.store.hostPlatform === 'windows') return this.view(tr("先选一个模型服务，连接后就可以聊天了。"));
    return this.view(tr("我们来连接一个大脑吧。你想用哪家服务？可以说 DeepSeek、OpenAI、Claude、Gemini、OpenRouter，或者「自定义服务」。\n\n不想一句句答？[用表单一次填完](pupu://model-setup)"), { stage: 'provider' });
  }
  async init(key) {
    this.key = key || '';
    if (this.store.config && this.key) return this.view(tr("我回来啦。大脑已连接，你想先聊什么？"));
    if (this.store.config) { this.pending = { ...this.store.config }; this.stage = 'key'; return this.view(tr("我还记得你选的模型。把它的 API 密钥交给我，就可以继续啦。密钥会安全保存，不会留在聊天记录里。")); }
    if (this.store.hostPlatform === 'windows') return this.view(tr("先选一个模型服务，连接后就可以聊天了。"), { stage: 'provider' });
    return this.view(tr("嗨，我是 Pupu，会一直住在这里陪你。先给我连接一个大脑吧——你想用哪家模型服务？例如 DeepSeek、OpenAI，或自定义服务。\n\n也可以直接[用表单一次填完](pupu://model-setup)。"), { stage: 'provider' });
  }
  async send(message, onDelta = () => {}, options = {}) {
    const trimmed = canonicalAction(message.trim());
    // Chinese input methods may produce full-width punctuation in URLs.
    const text = /^https?[：:]/i.test(trimmed) ? trimmed.replaceAll('：', ':').replaceAll('。', '.') : trimmed;
    // Treat every entry in the secret step as a secret; never forward it as chat.
    if (text === '取消设置') { this.stage = null; this.pending = null; return this.view(tr("好，先不改。需要时跟我说「设置模型」就行。")); }
    if (this.stage !== 'key') {
      if (!this.stage && text === '休息一下') return this.view(tr("好，我眯一会儿。需要我时点点我就好。"), { mood: 'sleep' });
      if (!this.stage && capabilityQuestion.test(text)) {
        const info = this.engine.capabilityInfo ? await this.engine.capabilityInfo(this.store.config) : this.engine.runtimeInfo(this.store.config);
        return this.view(tr("我是 Pupu，使用 {0} {1}。\n当前配置模型：{2}{3}。这是服务配置标识。\n{4}", [info.harness, info.version, info.model || tr("还未设置"), info.provider ? `（${info.provider}）` : '', (currentLocale() === 'zh-Hans' ? capabilityText(info) : tr("查看能力中心了解当前启用的能力和授权状态。"))]));
      }
      if (/^(?:查看任务|我的任务|有哪些定时任务)[？?。]*$/.test(text) && this.engine.scheduler) {
        const tasks = this.engine.scheduler.list();
        return this.view(tasks.length ? tasks.map(t => `${t.title} · ${t.status} · ${new Date(t.dueAt).toLocaleString(currentLocale(), { timeZone: this.engine.timeZone })}\nID：${t.id}`).join('\n\n') : tr("还没有定时任务。可以说「10分钟后提醒我喝水」，或者告诉我什么时候要完成什么任务。"));
      }
      const reminder = /^(\d+(?:\.\d+)?)\s*(秒钟?|分钟?|小时|s|sec(?:onds?)?|mins?|minutes?|h|hours?)\s*后\s*(?:提醒我|叫我|跟我|给我)[：:,，\s]*(.+)$/i.exec(text);
      const englishReminder = /^remind me in (\d+) (seconds?|minutes?|hours?) to (.+)$/i.exec(text);
      const match = reminder || englishReminder;
      if (match && this.engine.scheduler) {
        if (this.store.abilities?.enabled('scheduler') === false) return this.view(tr("定时任务已关闭，可以在能力中心重新开启。"));
        const multiplier = /^(?:小时|h|hours?)$/i.test(match[2]) ? 3600000 : /^(?:分|分钟|min|mins|minutes?)$/i.test(match[2]) ? 60000 : 1000;
        const dueAt = new Date(Date.now() + Number(match[1]) * multiplier).toISOString();
        const task = await this.engine.scheduler.create({ kind: 'reminder', title: match[3].slice(0, 100), text: match[3], dueAt });
        return this.view(tr("安排好啦，{0}{1}后提醒你：{2}。到点我会在桌面弹出对话。", ['', new Intl.NumberFormat(currentLocale(), { style: 'unit', unit: multiplier === 3600000 ? 'hour' : multiplier === 60000 ? 'minute' : 'second', unitDisplay: 'long' }).format(Number(match[1])), task.text]), { mood: 'happy' });
      }
      if (this.store.config && CAPACITY_SET.test(text)) {
        const [, window, output] = CAPACITY_SET.exec(text);
        const requestedWindow = Number(window);
        const requestedOutput = output ? Number(output) : null;
        const current = declaredModelLimits(this.store.config);
        // Validate against the current configuration *before* writing anything: an
        // invalid entry must never be able to delete a declaration that works.
        const candidate = { ...this.store.config, contextWindow: requestedWindow,
          ...(requestedOutput ? { maxTokens: requestedOutput } : {}) };
        const accepted = declaredModelLimits(candidate);
        const problems = [];
        if (accepted.contextWindow !== requestedWindow) problems.push(tr("上下文 {0} 不合理", [requestedWindow]));
        if (requestedOutput && accepted.maxTokens !== requestedOutput) problems.push(tr("每轮输出 {0} 不合理", [requestedOutput]));
        // Only an *implicit* change is refused: when the user names the output budget,
        // a valid explicit value is their decision and has to be saved as asked.
        if (!problems.length && !requestedOutput && current.maxTokens && accepted.maxTokens !== current.maxTokens) {
          problems.push(tr("新上下文会把每轮输出从 {0} 变成 {1}", [current.maxTokens, accepted.maxTokens ?? tr("未声明")]));
        }
        if (problems.length) {
          return this.view(tr("这次没有改动，因为：{0}。\n（上下文至少 1024；每轮输出至少 256 且不超过上下文。）\n当前仍是：上下文 {1}、每轮输出上限 {2}。", [problems.join('；'), current.contextWindow ?? tr("未声明"), current.maxTokens ?? tr("未声明")]));
        }
        await this.store.saveConfig(candidate);
        return this.view(tr("现在声明为：上下文 {0}、每轮输出上限 {1}。", [accepted.contextWindow, accepted.maxTokens ?? tr("未声明")]));
      }
      if (this.store.config && CAPACITY_CLEAR.test(text)) {
        const cleared = { ...this.store.config };
        delete cleared.contextWindow; delete cleared.maxTokens; delete cleared.modelMaxOutput;
        await this.store.saveConfig(cleared);
        return this.view(tr("已清除声明的容量，之后按服务商规格或保守回退处理。"));
      }
      if (CAPACITY_VIEW.test(text)) {
        const info = this.engine.runtimeInfo?.(this.store.config) || {};
        const declared = ['contextWindow', 'maxTokens', 'modelMaxOutput']
          .filter(key => this.store.config?.[key] != null)
          .map(key => `${key}=${this.store.config[key]}`).join('、');
        return this.view(tr("当前生效：上下文 {0} token（来源：{1}）。\n{2}\n可以说「设置容量 200000」或「设置容量 200000 8192」；说「清除容量」恢复默认。", [info.contextWindow ?? tr("未知"), info.contextSource ?? tr("未知"), declared ? tr("你声明过：{0}。", [declared]) : tr("你还没声明过容量，现在用的是服务商规格或保守回退。")]));
      }
    }
    if (setupCommand.test(text)) return this.startSetup();
    if (this.stage === 'key') {
      if (!text || text.length > 4096 || /\s/.test(text)) return this.view(tr("请只粘贴密钥本身，不需要加其他文字。"));
      try {
        await this.engine.run(this.pending, text, 'OK', () => {}, true);
        await this.store.saveConfig(this.pending);
        // The account travels with the acknowledgement so the app can file the key under the
        // service it belongs to as well as under the active slot. Without it, switching back to
        // this setup later would find the model remembered but the key already overwritten.
        const keyAccount = serviceAccount(this.pending || {});
        this.key = text; this.stage = null; this.pending = null;
        return this.view(tr("连接成功，我准备好啦。你想让我怎么称呼你？"), { mood: 'happy', acceptedKey: true, keyAccount });
      } catch (error) { await recordFailure(this.store.root, { phase: 'setup', error, config: this.pending || this.store.config }); return this.view(friendlyError(error)); }
    }
    if (!this.stage && (!this.store.config || !this.key)) { this.stage = 'provider'; this.pending = {}; }
    if (this.stage === 'provider') {
      if (/自定义|兼容|第三方/i.test(text) || /^https?:\/\//i.test(text)) {
        this.pending = { ...this.pending, provider: 'pupu-custom', api: 'openai-completions' };
        this.stage = 'url';
        if (/^https?:\/\//i.test(text)) return this.send(text);
        return this.view(tr("把服务的 API 地址发给我，例如 https://你的服务/v1。默认按 OpenAI 兼容方式连接。"));
      }
      const provider = providers.find(p => p.names.test(text));
      if (!provider) return this.view(tr("告诉我服务的名字就好，比如 DeepSeek、OpenAI；第三方地址可以选「自定义服务」。"));
      this.pending = { ...this.pending, provider: provider.id }; this.stage = 'model';
      const models = this.engine.modelNames(provider.id);
      return this.view(tr("想用哪个模型？请发它的模型名称。{0}也可以说「有哪些模型」。", [models.length ? tr("例如：{0}。", [models.slice(0, 3).join('、')]) : '']));
    }
    if (this.stage === 'url') {
      let url;
      try { url = new URL(text); } catch { return this.view(tr("这个地址没识别出来，请发完整的 API 地址。")); }
      if (url.username || url.password || url.search || url.hash ||
          !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
        return this.view(tr("请使用不含密钥的 HTTPS API 地址；本机服务也可以用 HTTP。"));
      }
      // The same URL may speak different protocols: recognise full endpoints, ask for bare
      // roots (/openai/v1).
      const style = apiStyleForUrl(url.href);
      this.pending.baseUrl = (style?.baseUrl || url.href).replace(/\/$/, '');
      if (style?.api) {
        Object.assign(this.pending, modelEndpoint({ baseUrl: url.href, api: style.api })); this.stage = 'model';
        return this.view(tr("好，按 {0} 方式连接。接着告诉我这个服务的模型名称。", [API_STYLES[style.api]]));
      }
      this.stage = 'api';
      return this.view(tr("这个地址用哪种接口？回 OpenAI、Responses、Anthropic 或 Gemini；不确定就回「默认」，按 OpenAI 兼容连。"));
    }
    if (this.stage === 'api') {
      const api = apiStyleFromText(text);
      if (!api) return this.view(tr("没听懂是哪种接口。回 OpenAI、Responses、Anthropic 或 Gemini 之一就好。"));
      Object.assign(this.pending, modelEndpoint({ ...this.pending, api })); this.stage = 'model';
      return this.view(tr("好，按 {0} 方式连接。接着告诉我这个服务的模型名称。", [API_STYLES[api]]));
    }
    if (this.stage === 'model') {
      const models = this.engine.modelNames(this.pending.provider);
      if (/哪些|列表|推荐/.test(text)) {
        // With a key, ask the server for the real list first; fall back to the built-in one
        // (third-party names only show up there).
        let remote = [];
        // A pending custom endpoint has not yet earned the active service's key.
        if (this.key && this.store.config && this.engine.remoteModelNames &&
            serviceAccount(this.pending) === serviceAccount(this.store.config)) {
          try { remote = await this.engine.remoteModelNames(this.pending, this.key); } catch { remote = []; }
        }
        const available = remote.length ? remote : models;
        if (!available.length) return this.view(tr("请使用服务提供方给出的模型名称。"));
        if (remote.length) return this.view(tr("服务端返回了 {0} 个模型，前几个是：{1}。把名字发给我就好。", [remote.length, remote.slice(0, 12).join('、')]));
        return this.view(tr("可用名称有：{0}。选一个发给我就好。", [available.slice(0, 12).join('、')]));
      }
      const model = text.replace(/^(?:用|使用|模型是|模型叫|模型[:：])\s*/, '').trim();
      if (!model || /\s/.test(model) || model.length > 200) return this.view(tr("请发模型的准确名称，不需要添加其他文字。"));
      if (!this.pending.baseUrl && !models.includes(model)) return this.view(tr("这个名称不在该服务的模型列表中。说「有哪些模型」我帮你列出来；第三方模型可以选「自定义服务」。"));
      this.pending.model = model;
      const previous = this.store.config;
      if (previous?.provider === this.pending.provider && previous?.model === model &&
          (previous?.baseUrl || '').replace(/\/$/, '') === (this.pending.baseUrl || '').replace(/\/$/, '')) {
        Object.assign(this.pending, tuningOf(previous));
      }
      this.stage = 'key';
      if (this.store.hostPlatform === 'windows') return this.view(tr("请输入 API 密钥。验证通过后会保存到 Windows 凭据管理器，不会写入聊天记录。"));
      return this.view(tr("最后，把 API 密钥粘贴给我。我会用它做一次很小的连接测试，成功后存到 Mac 钥匙串；不会写入聊天记录或记忆。"));
    }
    if (/^(?:查看记忆|你记住了什么|我的记忆)[？?。]*$/.test(text)) {
      return this.view(this.store.memories.length ? tr("我记着这些：\n{0}\n\n要改就说「改记忆 旧内容 → 新内容」；要删就说「忘记 关键词」。", [this.store.memories.map(m => `• [${m.id}] ${m.text}\n  ${m.scope === 'global' ? '全局' : m.scope} · ${m.source ? '来源已关联，可在记忆页查看' : '旧版记忆，来源未知'}`).join('\n')]) : tr("还没有保存长期记忆。你可以跟我说「记住……」。"));
    }
    if (/^忘记\s*.+/.test(text)) {
      const fact = text.replace(/^忘记\s*/, '').trim();
      try {
        const removed = await this.store.forget(fact);
        return this.view(tr("好，只移除了这一条（之前的聊天记录仍保留）：\n• {0}", [removed.text]));
      } catch (error) { return this.view(String(error?.message || error)); }
    }
    if (this.store.abilities?.enabled('memory') === false && /^(?:改记忆|修改记忆)/.test(text)) return this.view(tr("长期记忆已关闭，可以在能力中心开启；已有记忆仍可查看或删除。"));
    const memoryEdit = /^(?:改记忆|修改记忆)\s*[:：]?\s*(.+?)\s*(?:→|->|=>|改成|改为)\s*(.+)$/.exec(text);
    if (memoryEdit) {
      try {
        const { entry, before } = await this.store.updateMemory(memoryEdit[1].trim(), memoryEdit[2].trim(), { source: { type: 'direct', text } });
        return this.view(tr("改好了：\n• 原来：{0}\n• 现在：{1}", [before, entry.text]), { mood: 'happy' });
      } catch (error) { return this.view(String(error?.message || error)); }
    }
    // Never store an accidentally pasted key, even outside setup.
    if (/^(?:sk-[\w-]{10,}|Bearer\s+\S+)$/.test(text)) return this.view(tr("这看起来是密钥。请先说「设置模型」，我会用安全输入接收它。"), { hideMessage: true });
    try {
      const reply = await this.engine.run(this.store.config, this.key, text, onDelta, false, options);
      return this.view(reply, { mood: /休息|睡/.test(text) ? 'sleep' : 'idle', taskCompleted: this.engine.lastRunCompleted === true });
    } catch (error) {
      await recordFailure(this.store.root, { phase: 'chat', error, config: this.store.config });
      return this.view(friendlyError(error));
    }
  }
}
