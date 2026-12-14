import { join } from 'node:path';
import { readJson, writeJson } from './store.mjs';

/// 做梦。
///
/// 用户在睡觉的时候，把这一天的对话理一遍；第二天他坐到电脑前、还没开口之前，
/// 那段话已经在那儿了。
///
/// 三条最容易做错的规矩，写在这里免得改代码时忘：
///
/// 1. **当天已经聊过就不发**。梦是「打开 app 时的问候」，人已经开口它就是多余的，
///    而且可能打断正在说的事。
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
  constructor(root, { now = () => Date.now(), history, generate, onDelivery = () => {}, enabled = () => true } = {}) {
    this.root = root;
    this.path = join(root, 'dreams.json');
    this.now = now;
    this.history = history;
    this.generate = generate;
    this.onDelivery = onDelivery;
    this.enabled = enabled;
    this.state = { activity: {}, dreams: {}, lastActiveAt: null };
    this.busy = false;
  }

  async init() {
    const saved = await readJson(this.path, { activity: {}, dreams: {}, lastActiveAt: null });
    this.state = {
      activity: saved?.activity && typeof saved.activity === 'object' ? saved.activity : {},
      dreams: saved?.dreams && typeof saved.dreams === 'object' ? saved.dreams : {},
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
        // 一天里最早的那条才有意义：它回答的是「他每天几点开始找我」。
        if (!this.state.activity[day] || clock < this.state.activity[day]) {
          this.state.activity[day] = clock;
          filled += 1;
        }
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

  async _maybeGenerate() {
    const now = this.now();
    // 最后一条消息之后安静够久才动手，否则总结的是半截的一天。
    const last = this.state.lastActiveAt ? new Date(this.state.lastActiveAt).getTime() : 0;
    if (!last || now - last < QUIET_MS) return;
    // 总结的是「最后活动那一天」，不是「现在那一天」。
    // 用户 23:00 说完最后一句、凌晨 1:30 才安静够，这时日历已经翻页了，
    // 拿 now 去取日期会去总结一个还没发生的一天，然后什么都没找到。
    const day = dayOf(last);
    const today = dayOf(now);
    if (day !== shiftDay(today, -1) || this.state.activity[today]) return;
    const previous = this.state.dreams[day];
    if (previous?.sent) return;
    // Discard a legacy draft made before the last conversation of the day.
    if (previous && !(Date.parse(previous.generatedAt) < last)) return;
    delete this.state.dreams[day];

    const messages = await this._messagesOf(day);
    if (!messages.length || !this.enabled() || this.state.activity[today]) return;
    let result;
    try { result = await this.generate(messages); } catch { return; }
    if (!this.enabled() || dayOf(this.now()) !== today || this.state.activity[today]) return;
    const trimmed = String(result?.text ?? result ?? '').trim();
    // 没有值得说的就什么都不留。宁可今天没有梦，不要有一个假的。
    if (!trimmed || trimmed === 'SKIP') {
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
    // 今天已经聊过：作废。人已经开口，梦就是多余的。
    if (this.state.activity[today]) return;
    const yesterday = shiftDay(today, -1);
    const dream = this.state.dreams[yesterday];
    if (!dream || dream.sent || !dream.text) return;
    const last = Date.parse(this.state.lastActiveAt);
    if (now - last < QUIET_MS || Date.parse(dream.generatedAt) < last) return;
    const due = this.sendTimeFor(today);
    if (due === null || now < due) return;

    try {
      const sessionId = await this._primarySession();
      const eligible = () => this.enabled() && !this.state.activity[today] && dayOf(this.now()) === today;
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
