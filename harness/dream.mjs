import { join } from 'node:path';
import { readJson, writeJson } from './store.mjs';

/// 做梦。
///
/// 用户在睡觉的时候，把这一天的对话理一遍；第二天他坐到电脑前、还没开口之前，
/// 那段话已经在那儿了。
///
/// 三条最容易做错的规矩，写在这里免得改代码时忘：
///
/// 1. **到点就发，过了中午不补**。到点时人还没开口就直接放那儿；已经开口就等这一轮
///    说完、对话安静下来（IDLE_MS）再补发——以前是「当天聊过就永远作废」，用户
///    09:2x 一来就把梦作废一整天。中午 12:00 之后昨天的梦就算了，第二天有新的。
/// 2. **空的一天不发**。每天报「今天没事」是让人关掉它的最快方式。
/// 3. **只发一次**。发过就不再发，第二天用新的。

const HOUR = 3600 * 1000;
/// 跨过本地午夜后仍要等到最后一次活动满两小时。
const QUIET_MS = 2 * HOUR;
/// 提前多久把话放那儿。用户通常 10:00 来，9:30 就该看到。
const LEAD_MS = 30 * 60 * 1000;
/// 学习作息只看最近这么多天。更早的作息不作数。
const LEARN_DAYS = 14;
/// 至少几天的数据才开始按学习结果发。少于 3 天用最近一次。
const MIN_DAYS_FOR_MEDIAN = 3;
const MAX_CHARS = 150;
/// 今天已经开口了，就等这一轮说完、对话安静这么久再补发。
const IDLE_MS = 5 * 60 * 1000;
/// 过了这个钟点（本地中午 12:00），昨天的梦不再补生成也不再补发。
const NOON_HOUR = 12;
/// 生成失败后的重试退避（分钟）：5 → 15 → 30 → 60，之后保持一小时一次。
/// 没有它，失败会每分钟打一次模型；有了它，一晚最多试个位数次。
const RETRY_MINUTES = [5, 15, 30, 60];

const dayOf = date => {
  const d = new Date(date);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const shiftDay = (day, delta) => {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 1, d + delta);
  return dayOf(date);
};

const minutesOf = hhmm => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};

// Never feed scheduled prompts (including legacy dream runs) or channel traffic
// back to the personal recap, even when learning the usual arrival time.
const personal = item => !item.source && (!item.kind || ['chat', 'project'].includes(item.kind));

export class Dreamer {
  /// `generate(messages)` 返回一段文本；返回 `SKIP` 表示今天没有值得说的。
  /// 由外面注入：模型怎么调是 engine 的事，这里只管「什么时候该算、算完放哪」。
  constructor(root, { now = () => Date.now(), history, generate, onDelivery = () => {}, onFailure = () => {}, enabled = () => true } = {}) {
    this.root = root;
    this.path = join(root, 'dreams.json');
    this.now = now;
    this.history = history;
    this.generate = generate;
    this.onDelivery = onDelivery;
    this.onFailure = onFailure;
    this.enabled = enabled;
    this.state = { activity: {}, dreams: {}, failures: {}, lastActiveAt: null };
    this.busy = false;
  }

  async init() {
    const saved = await readJson(this.path, { activity: {}, dreams: {}, lastActiveAt: null });
    this.state = {
      activity: saved?.activity && typeof saved.activity === 'object' ? saved.activity : {},
      dreams: saved?.dreams && typeof saved.dreams === 'object' ? saved.dreams : {},
      failures: saved?.failures && typeof saved.failures === 'object' ? saved.failures : {},
      lastActiveAt: typeof saved?.lastActiveAt === 'string' ? saved.lastActiveAt : null,
    };
    return this;
  }

  async _save() {
    await writeJson(this.path, this.state);
  }

  /// 每次用户发消息都调一次。只记时间和日期，不记内容。
  async recordActivity(at = this.now()) {
    const day = dayOf(at);
    if (!this.state.activity[day]) this.state.activity[day] = this.toClock(at);
    this.state.lastActiveAt = new Date(at).toISOString();
    // 只留最近两周，更早的没有用了。
    const cutoff = dayOf(at - LEARN_DAYS * 24 * HOUR);
    for (const key of Object.keys(this.state.activity)) {
      if (key < cutoff) delete this.state.activity[key];
    }
    await this._save();
  }

  toClock(at) {
    const d = new Date(at);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  /// 从历史会话回填作息：老用户升级当天就该有数据，不用从零开始学。
  ///
  /// 只使用个人会话中用户消息的时间戳。
  async backfill() {
    if (!this.history) return 0;
    let list;
    try { list = (await this.history.list())?.items ?? []; } catch { return 0; }
    const cutoff = dayOf(this.now() - LEARN_DAYS * 24 * HOUR);
    const before = this.state.lastActiveAt;
    let filled = 0;
    // 每天最早的一条真实用户消息，才是「他几点开始找我」的答案。
    const earliest = {};
    for (const item of list.filter(personal)) {
      let opened;
      try { opened = await this.history.open(item.id); } catch { continue; }
      const messages = Array.isArray(opened?.messages) ? opened.messages : [];
      for (const message of messages) {
        if (message?.role !== 'user') continue;
        const at = new Date(message.createdAt || 0).getTime();
        if (!Number.isFinite(at) || at <= 0) continue;
        const day = dayOf(at);
        if (day < cutoff) continue;
        if (!this.state.lastActiveAt || at > Date.parse(this.state.lastActiveAt)) {
          this.state.lastActiveAt = new Date(at).toISOString();
        }
        const clock = this.toClock(at);
        if (!earliest[day] || clock < earliest[day]) earliest[day] = clock;
      }
    }
    // 以真实消息为准，而不是只往更早改：以前把任务提示、造梦 prompt 也当成了用户消息，
    // 那些脏值（08:00、01:09 之类）只有重算才改得回来。
    for (const [day, clock] of Object.entries(earliest)) {
      if (this.state.activity[day] !== clock) {
        this.state.activity[day] = clock;
        filled += 1;
      }
    }
    if (filled || before !== this.state.lastActiveAt) await this._save();
    return filled;
  }

  /// 明天的发信时间。返回今天之内的时间戳，或者 null 表示算不出来（不发）。
  sendTimeFor(day) {
    const days = Object.keys(this.state.activity).sort();
    if (!days.length) return null;
    let clock;
    if (days.length < MIN_DAYS_FOR_MEDIAN) {
      clock = this.state.activity[days[days.length - 1]];
    } else {
      const minutes = days
        .slice(-LEARN_DAYS)
        .map(day => minutesOf(this.state.activity[day]))
        .filter(n => n !== null)
        .sort((a, b) => a - b);
      if (!minutes.length) return null;
      clock = minutes[Math.floor(minutes.length / 2)];
    }
    const base = minutesOf(typeof clock === 'number'
      ? `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}`
      : clock);
    if (base === null) return null;
    const [y, m, d] = day.split('-').map(Number);
    const target = new Date(y, m - 1, d, 0, 0, 0, 0).getTime() + base * 60 * 1000 - LEAD_MS;
    return target;
  }

  /// 每分钟调一次。两件事：该生成了就生成，该发了就发。
  async tick() {
    if (this.busy || !this.enabled()) return;
    this.busy = true;
    try {
      await this._maybeGenerate();
      await this._maybeDeliver();
    } finally {
      this.busy = false;
    }
  }

  /// 过了中午（本地 12:00）这一天就翻篇：不再补生成，也不再补发。
  beforeNoon(at = this.now()) {
    return new Date(at).getHours() < NOON_HOUR;
  }

  /// 今天还没开口 → 直接可以发；已经开口 → 等这一轮说完、对话安静 IDLE_MS 再补发。
  _idleForDelivery(now) {
    if (!this.state.activity[dayOf(now)]) return true;
    const last = Date.parse(this.state.lastActiveAt || '');
    return Number.isFinite(last) && now - last >= IDLE_MS;
  }

  /// 失败不能悄悄消失：记下最后一次失败、试了几次、什么时候再试。
  /// stopReason / errorCode / message 都留着，下次再出问题不用猜。
  async _recordFailure(day, error) {
    const failures = (this.state.failures ??= {});
    const attempts = Number(failures[day]?.attempts || 0) + 1;
    const minutes = RETRY_MINUTES[Math.min(attempts - 1, RETRY_MINUTES.length - 1)];
    failures[day] = {
      attempts,
      stopReason: String(error?.stopReason || ''),
      errorCode: String(error?.code || ''),
      message: String(error?.detail || error?.message || '').slice(0, 300),
      lastAttemptAt: new Date(this.now()).toISOString(),
      nextRetryAt: new Date(this.now() + minutes * 60 * 1000).toISOString(),
    };
    await this._save();
    try { this.onFailure(day, failures[day]); } catch { /* 记日志失败不能反过来影响做梦 */ }
  }

  async _maybeGenerate() {
    const now = this.now();
    const today = dayOf(now);
    const day = shiftDay(today, -1);

    // 中午之后不补：昨天的梦到这时已经晚了，第二天会有新的。
    if (!this.beforeNoon(now)) return;

    const previous = this.state.dreams[day];
    if (previous?.sent || previous?.skipped) return;

    // 刚失败过：等退避时间到了再试，别每分钟打一次模型。
    const failure = this.state.failures?.[day];
    if (failure?.nextRetryAt && now < Date.parse(failure.nextRetryAt)) return;

    // 总结的是昨天那一天，不是「现在」这一天：用户 23:00 说完最后一句、
    // 凌晨才安静够时日历已经翻页，拿 now 取日期会去总结一个空日子。
    const messages = await this._messagesOf(day);
    if (!messages.length) return;
    const lastMaterial = messages[messages.length - 1].at;
    // 昨天最后一句之后安静够久才动手，否则总结的是半截的一天。
    if (now - lastMaterial < QUIET_MS) return;
    // 旧稿写于昨天最后一句之前 → 丢掉重写；写在其后的稿子就是最新的。
    if (previous && !(Date.parse(previous.generatedAt) < lastMaterial)) return;
    delete this.state.dreams[day];

    if (!this.enabled()) return;
    let result;
    try { result = await this.generate(messages); } catch (error) {
      await this._recordFailure(day, error);
      return;
    }
    // 生成期间情况变了（关了能力／跨天／过了中午）：结果作废，不记失败。
    if (!this.enabled() || dayOf(this.now()) !== today || !this.beforeNoon(this.now())) return;

    const trimmed = String(result?.text ?? result ?? '').trim();
    // 空回答不是「今天没事」，多半是模型抽风：记失败，留着退避重试。
    if (!trimmed) {
      await this._recordFailure(day, Object.assign(new Error('DREAM_EMPTY'), { code: 'EMPTY_RESPONSE' }));
      return;
    }
    if (failure) delete this.state.failures[day];
    // 没有值得说的就什么都不留。宁可今天没有梦，不要有一个假的。
    if (trimmed === 'SKIP') {
      this.state.dreams[day] = { text: '', skipped: true, generatedAt: new Date(now).toISOString() };
      await this._save();
      return;
    }
    this.state.dreams[day] = {
      text: Array.from(trimmed).slice(0, MAX_CHARS).join(''),
      model: result?.model,
      generatedAt: new Date(now).toISOString(),
      sent: false,
    };
    await this._save();
  }

  async _maybeDeliver() {
    const now = this.now();
    const today = dayOf(now);
    if (!this.beforeNoon(now)) return;
    const yesterday = shiftDay(today, -1);
    const dream = this.state.dreams[yesterday];
    if (!dream || dream.sent || !dream.text) return;
    const due = this.sendTimeFor(today);
    if (due === null || now < due) return;
    // 今天已经开口：等这一轮说完、安静 IDLE_MS 再补发，别插进正在说的话里。
    if (!this._idleForDelivery(now)) return;

    try {
      const sessionId = await this._primarySession();
      const eligible = () => this.enabled() && dayOf(this.now()) === today
        && this.beforeNoon(this.now()) && this._idleForDelivery(this.now());
      if (!sessionId || !eligible()) return;
      const inserted = await this.history.appendDream(sessionId, dream.text, yesterday, dream.model, eligible);
      if (inserted === null) return;
      dream.sent = true;
      dream.sentAt = new Date(now).toISOString();
      if (inserted !== false) this.onDelivery(sessionId);
      await this._save();
    } catch {
      // Next tick retries safely: history checks the day before appending.
    }
  }

  /// 当天的用户消息，只取文字，按时间排。给生成用，不是给展示用的。
  async _messagesOf(day) {
    if (!this.history) return [];
    let list;
    try { list = (await this.history.list())?.items ?? []; } catch { return []; }
    const out = [];
    for (const item of list.filter(personal)) {
      let opened;
      try { opened = await this.history.open(item.id); } catch { continue; }
      for (const message of opened?.messages ?? []) {
        if (message?.role !== 'user') continue;
        const at = new Date(message.createdAt || 0).getTime();
        if (!Number.isFinite(at) || dayOf(at) !== day) continue;
        const text = String(message.text ?? '').trim();
        if (text) out.push({ text, at });
      }
    }
    out.sort((a, b) => a.at - b.at);
    return out;
  }

  /// 主会话：梦是整体回顾，不归哪个项目。
  async _primarySession() {
    if (!this.history) return null;
    try {
      const items = (await this.history.list())?.items ?? [];
      const primary = items.find(item => item.isDefault && personal(item));
      return primary?.id ?? null;
    } catch {
      return null;
    }
  }
}
