import { join } from 'node:path';
import { readJson, writeJson } from './store.mjs';

/// Dreams.
///
/// While the user sleeps, tidy up the day's conversations. By the time they sit
/// down the next morning, before they say a word, the note is already there.
///
/// Three rules that are easy to get wrong:
///
/// 1. **Deliver at the due time; after noon, give up.** If the user hasn't spoken
///    yet, put it there as usual; if they already have, wait for the turn to end
///    and IDLE_MS of quiet. (It used to be "spoken today = void": arriving at
///    09:2x killed the whole day's dream.) After local noon, yesterday's dream is dropped — tomorrow has a new one.
/// 2. **No dream for an empty day** — a daily "nothing today" is the fastest way to get switched off.
/// 3. **Once only.** Sent means sent; the next day uses a new dream.

const HOUR = 3600 * 1000;
/// Even across local midnight, wait until the last activity is two hours old.
const QUIET_MS = 2 * HOUR;
/// How early to put it there. Users usually arrive at 10:00, so it should be visible by 9:30.
const LEAD_MS = 30 * 60 * 1000;
/// Routine learning only looks at this many recent days.
const LEARN_DAYS = 14;
/// At least this many days before using the median; fewer than 3 uses the latest day.
const MIN_DAYS_FOR_MEDIAN = 3;
const MAX_CHARS = 1000;
/// Over the cap, cut at a sentence end instead of mid-word: the note is read as a
/// message, and half a sentence reads like a bug. A single sentence longer than the
/// cap is kept whole (up to twice the cap) rather than broken.
const clipDream = (text, limit = MAX_CHARS) => {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const isEnd = ch => '。！？!?…\n'.includes(ch);
  const head = chars.slice(0, limit);
  for (let i = head.length - 1; i >= 0; i -= 1) {
    if (isEnd(head[i])) return head.slice(0, i + 1).join('').trimEnd();
  }
  const tail = chars.slice(limit, limit * 2);
  for (let i = 0; i < tail.length; i += 1) {
    if (isEnd(tail[i])) return chars.slice(0, limit + i + 1).join('').trimEnd();
  }
  return `${head.join('')}…`;
};
/// If the user already spoke today, wait for this much quiet before the late delivery.
const IDLE_MS = 5 * 60 * 1000;
/// Past this local hour (noon), yesterday's dream is no longer generated or delivered.
const NOON_HOUR = 12;
/// Retry backoff after a failed generation (minutes): 5 -> 15 -> 30 -> 60, then hourly.
/// Without it a failure would call the model every minute; with it, a night has a handful of attempts.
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
  /// `generate(messages)` returns a text; `SKIP` means nothing worth mentioning today.
  /// Injected from outside: how the model is called is the engine's business; this class only decides when to dream and where to put it.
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

  // Owner DMs delay a morning interruption without entering the personal recap or its routine.
  async recordChannelActivity() {
    this.state.lastActiveAt = new Date(this.now()).toISOString();
    await this._save();
  }

  /// Called on every user message. Records time and date only — never content.
  async recordActivity(at = this.now()) {
    const day = dayOf(at);
    if (!this.state.activity[day]) this.state.activity[day] = this.toClock(at);
    this.state.lastActiveAt = new Date(at).toISOString();
    // Keep only the last two weeks; older days are no longer useful.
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

  /// Backfill the routine from history so existing users have data on day one.
  ///
  /// Uses personal-session user messages only.
  async backfill() {
    if (!this.history) return 0;
    let list;
    try { list = (await this.history.list())?.items ?? []; } catch { return 0; }
    const cutoff = dayOf(this.now() - LEARN_DAYS * 24 * HOUR);
    const before = this.state.lastActiveAt;
    let filled = 0;
    // The earliest real user message of a day answers "when does he start talking to me".
    const earliest = {};
    for (const item of list.filter(personal)) {
      const modified = Date.parse(item.updatedAt);
      if (Number.isFinite(modified) && dayOf(modified) < cutoff) continue;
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
    // Trust the real messages, not only "earlier wins": task prompts and dream
    // prompts used to count as user messages; only a recompute heals those values.
    for (const [day, clock] of Object.entries(earliest)) {
      if (this.state.activity[day] !== clock) {
        this.state.activity[day] = clock;
        filled += 1;
      }
    }
    if (filled || before !== this.state.lastActiveAt) await this._save();
    return filled;
  }

  /// When to deliver on `day`. A timestamp inside that day, or null if it cannot be computed.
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

  /// Called once a minute: generate when it is time to generate, deliver when it is time to deliver.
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

  /// Past local noon this day is closed: no late generation, no late delivery.
  beforeNoon(at = this.now()) {
    return new Date(at).getHours() < NOON_HOUR;
  }

  /// Not spoken today → deliver now; already spoken → wait for IDLE_MS of quiet.
  _idleForDelivery(now) {
    const last = Date.parse(this.state.lastActiveAt || '');
    if (!this.state.activity[dayOf(now)] && (!Number.isFinite(last) || dayOf(last) !== dayOf(now))) return true;
    return Number.isFinite(last) && now - last >= IDLE_MS;
  }

  /// Failures must not vanish silently: record the last failure, attempt count
  /// and next retry, keeping stopReason / errorCode / message for later.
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
    try { this.onFailure(day, failures[day]); } catch { /* logging must never break dreaming */ }
  }

  async _maybeGenerate() {
    const now = this.now();
    const today = dayOf(now);
    const day = shiftDay(today, -1);

    // Nothing after noon: yesterday's dream is late by now, and tomorrow brings a new one.
    if (!this.beforeNoon(now)) return;

    const previous = this.state.dreams[day];
    if (previous?.sent || previous?.skipped) return;

    // Just failed: wait out the backoff instead of hitting the model every minute.
    const failure = this.state.failures?.[day];
    if (failure?.nextRetryAt && now < Date.parse(failure.nextRetryAt)) return;

    // Summarise yesterday, not "today": when the user's last word is at 23:00
    // and quiet comes after midnight, now already points at an empty new day.
    const messages = await this._messagesOf(day);
    if (!messages.length) return;
    const lastMaterial = messages[messages.length - 1].at;
    // Only after quiet following yesterday's last message, or we summarise half a day.
    if (now - lastMaterial < QUIET_MS) return;
    // A draft older than yesterday's last message is stale; a newer draft is current.
    if (previous && !(Date.parse(previous.generatedAt) < lastMaterial)) return;
    delete this.state.dreams[day];

    if (!this.enabled()) return;
    let result;
    try { result = await this.generate(messages); } catch (error) {
      await this._recordFailure(day, error);
      return;
    }
    // Something changed mid-generation (ability off / cross-day / past noon): drop the result, not counted as failure.
    if (!this.enabled() || dayOf(this.now()) !== today || !this.beforeNoon(this.now())) return;

    const trimmed = String(result?.text ?? result ?? '').trim();
    // An empty answer is not "nothing today" — usually a model hiccup: record a failure and retry with backoff.
    if (!trimmed) {
      await this._recordFailure(day, Object.assign(new Error('DREAM_EMPTY'), { code: 'EMPTY_RESPONSE' }));
      return;
    }
    if (failure) delete this.state.failures[day];
    // Nothing worth saying leaves nothing. Better no dream than a fake one.
    if (trimmed === 'SKIP') {
      this.state.dreams[day] = { text: '', skipped: true, generatedAt: new Date(now).toISOString() };
      await this._save();
      return;
    }
    this.state.dreams[day] = {
      text: clipDream(trimmed),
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
    // Already spoke today: wait out IDLE_MS of quiet, don't cut into the conversation.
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

  /// The day's user messages, text only, time-ordered. For generation, not for display.
  async _messagesOf(day) {
    if (!this.history) return [];
    let list;
    try { list = (await this.history.list())?.items ?? []; } catch { return []; }
    const out = [];
    for (const item of list.filter(personal)) {
      const modified = Date.parse(item.updatedAt);
      if (Number.isFinite(modified) && dayOf(modified) < day) continue;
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

  /// Primary session: a dream is an overall recap, not tied to a project.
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
