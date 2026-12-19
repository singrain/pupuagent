import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WecomBot } from './wecom-aibot.mjs';
import { beginLogin, pollLogin, WeixinBot } from './weixin.mjs';


const field = (value, limit = 256) => typeof value === 'string' && value.trim().length <= limit &&
  !/[\r\n]/.test(value) ? value.trim() : '';

// Mac keeps its existing WeCom registry. A new owner binding gets a
// fresh chat key so reminders cannot silently follow an account replacement.
export class OwnerChannels {
  constructor({ root, gateway, fetcher = fetch, socketFactory, desktop = false }) {
    Object.assign(this, { root, gateway, fetcher, socketFactory });
    this.ids = desktop ? ['weixin'] : ['wecom', 'weixin'];
    this.prefix = desktop ? 'channel-' : 'linux-';
    this.profiles = new Map();
    this.writes = new Map();
    this.busy = new Set();
    this.closed = false;
  }
  path(id) { return join(this.root, this.prefix + id + '.json'); }
  persist(id, profile) {
    const path = this.path(id);
    const data = profile && JSON.stringify(profile);
    const write = (this.writes.get(id) || Promise.resolve()).catch(() => {}).then(async () => {
      if (!data) return rm(path, {force:true});
      const tmp = path + '.tmp';
      try {
        await writeFile(tmp, data, {mode:0o600});
        await rename(tmp, path);
      } finally { await rm(tmp, {force:true}); }
    });
    this.writes.set(id, write);
    return write;
  }
  async start() {
    for (const id of this.ids) {
      let profile;
      try { profile = JSON.parse(await readFile(this.path(id), 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') continue; throw Error('CHANNEL_CONFIG_INVALID'); }
      if (!profile?.owner || !profile.botId || !profile.secret || !profile.chatKey) throw Error('CHANNEL_CONFIG_INVALID');
      this.profiles.set(id, profile);
      if (profile.enabled) void this.restore(id, profile);
    }
  }
  async restore(id, profile, delay = 2000) {
    try { await this.activate(id, profile, false); }
    catch {
      if (!this.closed && this.profiles.get(id) === profile && profile.enabled) {
        const timer = setTimeout(() => {
          if (!this.closed && this.profiles.get(id) === profile && !this.busy.has(id))
            void this.restore(id, profile, Math.min(delay * 2, 60000));
        }, delay);
        timer.unref();
      }
    }
  }
  state() {
    return this.ids.map(id => {
      const profile = this.profiles.get(id);
      const live = this.gateway.connections.get(id);
      return { id, configured:!!profile, enabled:!!profile?.enabled,
        owner:profile?.owner || '', botId:profile?.botId || '',
        status:live?.bot.status || (profile?.enabled ? 'reconnecting' : 'disabled'),
        lastMessageAt:live?.lastMessageAt || null, failed:!!live?.bot.failed };
    });
  }
  async activate(id, profile, save = true, authorized = () => true) {
    const live = { chatKey:profile.chatKey, owner:profile.owner };
    const current = () => !this.closed && this.gateway.connections.get(id) === live;
    const onMessage = message => {
      if (!current() || !live.ready || message.chatType !== 'single' || message.userId !== profile.owner) return;
      live.lastMessageAt = new Date().toISOString();
      if (id === 'weixin' && this.remoteCommand?.(message, live.bot, current)) return;
      this.gateway.handleMessage(id, {...message, chatKey:profile.chatKey}, live.bot)
        .catch(() => { live.bot.failed = true; });
    };
    const bot = id === 'wecom'
      ? new WecomBot({ ...profile, socketFactory:this.socketFactory, onMessage,
          onStatus:({status}) => { if (current() && status === 'online') live.bot.failed = false; },
          onError:() => { if (current()) live.bot.failed = true; } })
      : new WeixinBot({ profile, fetcher:this.fetcher, onMessage,
          onStatus:status => { if (current()) this.gateway.emit({channel:id, status}); },
          persist:() => current() ? this.persist(id, profile) : Promise.resolve() });
    live.bot = bot;
    bot.current = current;
    this.gateway.connections.set(id, live);
    try {
      if (id === 'wecom') await bot.connect();
      if (!current() || !authorized()) throw Error('CHANNEL_CANCELLED');
      if (save) await this.persist(id, profile);
      this.profiles.set(id, profile);
      live.ready = true;
      if (id === 'weixin') { this.gateway.emit({channel:id, status:bot.status}); void bot.poll(); }
    } catch (e) {
      if (current()) this.gateway.connections.delete(id);
      bot.close();
      throw e;
    }
  }
  async stop(id) {
    const live = this.gateway.connections.get(id);
    if (live && this.gateway.answer?.queueKey === id + ':' + live.chatKey) this.gateway.answer.resolve(-1);
    await this.gateway.stop(id);
  }
  async close() {
    this.closed = true;
    this.login?.abort.abort();
    this.login = null;
    for (const id of this.ids) await this.stop(id);
    await Promise.allSettled(this.writes.values());
  }
  async manage(body, device, authorized) {
    const id = body.channelId;
    if (!authorized()) throw Error('ADMIN_REQUIRED');
    if (body.action === 'list') return { channels:this.state() };
    if (!this.ids.includes(id)) throw Error('CHANNEL_INVALID');
    if (body.action === 'cancel' && id === 'weixin') {
      if (this.login?.device === device && this.login.ticket === body.ticket) {
        this.login.abort.abort();
        this.login = null;
      }
      return {ok:true};
    }
    if (this.busy.has(id)) throw Error('CHANNEL_BUSY');
    this.busy.add(id);
    try {
      const old = this.profiles.get(id);
      const action = body.action;
      if (action === 'disconnect' || action === 'forget') {
        if (id === 'weixin') { this.login?.abort.abort(); this.login = null; }
        const next = old && action === 'disconnect' ? {...old, enabled:false} : null;
        this.profiles.delete(id);
        await this.stop(id);
        await this.persist(id, next);
        if (next) this.profiles.set(id, next);
      } else if (action === 'resume' && old && !old.enabled) {
        await this.activate(id, {...old, enabled:true}, true, authorized);
      } else if (id === 'wecom' && action === 'connect' && !old) {
        const owner = field(body.owner), botId = field(body.botId), secret = field(body.secret, 4096);
        if (!owner || !botId || !secret) throw Error('CHANNEL_CREDENTIALS_MISSING');
        await this.activate(id, {owner, botId, secret, enabled:true, chatKey:'single:' + randomUUID()}, true, authorized);
      } else if (id === 'weixin' && action === 'qr' && !old) {
        const login = await beginLogin(this.fetcher);
        if (!authorized()) throw Error('CHANNEL_CANCELLED');
        this.login = {...login, device, ticket:randomUUID(), abort:new AbortController()};
        return { image:login.image, ticket:this.login.ticket };
      } else if (id === 'weixin' && action === 'poll' && !old) {
        const login = this.login;
        if (!login || login.device !== device || login.ticket !== body.ticket) throw Error('CHANNEL_QR_EXPIRED');
        const result = await pollLogin(this.fetcher, login, body.verification);
        if (!authorized() || this.login !== login || Date.now() > login.expires) throw Error('CHANNEL_QR_EXPIRED');
        if (result.status === 'expired' || result.status === 'confirmed') this.login = null;
        if (result.status !== 'confirmed') return {status:result.status};
        await this.activate(id, {...result.profile, enabled:true, chatKey:'single:' + randomUUID()}, true, authorized);
      } else throw Error('CHANNEL_INVALID');
      return {channels:this.state()};
    } finally { this.busy.delete(id); }
  }
}
