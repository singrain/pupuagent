import { downloadWeixinAttachments } from './weixin-media.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import QRCode from 'qrcode';
import { splitReply } from './gateway.mjs';

const origin = 'https://ilinkai.weixin.qq.com';
// Wire format checked against @tencent-weixin/openclaw-weixin 2.4.10.
const version = '2.4.10';
function checkedOrigin(value) {
  const url = new URL(value || origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^[a-z0-9.-]+\.(weixin\.qq\.com|wechat\.com)$/.test(url.hostname)) throw Error('WEIXIN_HOST');
  return url.origin;
}

async function request(fetcher, base, route, { token, body, signal, timeout = 15000 } = {}) {
  const headers = { 'iLink-App-Id':'bot', 'iLink-App-ClientVersion':String(0x02040a) };
  const deadline = AbortSignal.timeout(timeout);
  const options = { headers, redirect:'error', signal:signal ? AbortSignal.any([signal, deadline]) : deadline };
  if (body) {
    Object.assign(headers, { 'Content-Type':'application/json', AuthorizationType:'ilink_bot_token',
      Authorization:'Bearer ' + token, 'X-WECHAT-UIN':Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64') });
    options.method = 'POST';
    options.body = JSON.stringify({ ...body, base_info:{ channel_version:version, bot_agent:'Pupu' } });
  }
  const response = await fetcher(checkedOrigin(base) + '/ilink/bot/' + route, options);
  if (response.status === 401) throw Error('WEIXIN_EXPIRED');
  if (!response.ok) throw Error('WEIXIN_NETWORK');
  // Preserve unsigned 64-bit message IDs before numeric rounding can merge them.
  const data = JSON.parse(await response.text(), (key, value, context) =>
    key === 'message_id' && typeof value === 'number' ? context.source : value);
  if (data.ret === -14 || data.errcode === -14) throw Error('WEIXIN_EXPIRED');
  if (data.ret || data.errcode) throw Error('WEIXIN_REJECTED');
  return data;
}

export async function beginLogin(fetcher) {
  const data = await request(fetcher, origin, 'get_bot_qrcode?bot_type=3');
  if (!data.qrcode || !data.qrcode_img_content) throw Error('WEIXIN_QR');
  const image = await QRCode.toDataURL(data.qrcode_img_content, { width:256, margin:4 });
  return { image, code:data.qrcode, base:origin, expires:Date.now() + 300000 };
}

export async function pollLogin(fetcher, login, verification) {
  if (Date.now() >= login.expires) return { status:'expired' };
  const query = new URLSearchParams({ qrcode:login.code });
  if (verification) {
    if (!/^\d{1,12}$/.test(verification)) throw Error('WEIXIN_CODE');
    query.set('verify_code', verification);
  }
  let data;
  try { data = await request(fetcher, login.base, 'get_qrcode_status?' + query, {timeout:35000, signal:login.abort.signal}); }
  catch (e) { if (e.name === 'TimeoutError') return { status:'wait' }; throw e; }
  if (data.status === 'scaned_but_redirect') {
    login.base = checkedOrigin('https://' + data.redirect_host);
    return {status:'scaned'};
  }
  if (data.status === 'confirmed') {
    if (!data.ilink_bot_id || !data.bot_token || !data.ilink_user_id) throw Error('WEIXIN_IDENTITY');
    return {status:'confirmed', profile:{ botId:data.ilink_bot_id, secret:data.bot_token,
      owner:data.ilink_user_id, base:checkedOrigin(data.baseurl || login.base) }};
  }
  return {status:['wait','scaned','need_verifycode'].includes(data.status) ? data.status : 'expired'};
}

export class WeixinBot {
  constructor({profile, fetcher, onMessage, persist, onStatus}) {
    Object.assign(this, {profile, fetcher, onMessage, persist, onStatus});
    this.abort = new AbortController();
    this._status = 'connecting';
  }
  get status() { return this._status; }
  set status(value) {
    if (this._status === value) return;
    this._status = value;
    this.onStatus?.(value);
  }
  post(route, body, timeout) {
    return request(this.fetcher, this.profile.base, route, {
      token:this.profile.secret, signal:this.abort.signal, body, timeout,
    });
  }
  async poll() {
    let failures = 0;
    const signal = this.abort.signal;
    while (!signal.aborted && this.status !== 'expired') {
      try {
        const data = await this.post('getupdates', { get_updates_buf:this.profile.cursor || '' }, 40000);
        if (signal.aborted || this.status === 'expired') return;
        this.status = 'online';
        failures = 0;
        const pending = [];
        const previous = {seen:this.profile.seen, cursor:this.profile.cursor, context:this.profile.context};
        for (const msg of data.msgs || []) {
          if (msg.message_type !== 1 || msg.from_user_id !== this.profile.owner || msg.group_id ||
              msg.to_user_id && msg.to_user_id !== this.profile.botId) continue;
          const id = String(msg.message_id || msg.client_id || '');
          if (!id || this.profile.seen?.includes(id)) continue;
          const items = Array.isArray(msg.item_list) ? msg.item_list : [];
          const plain = items.filter(x => x?.type === 1).map(x => x.text_item?.text);
          const voice = items.filter(x => x?.type === 3);
          const clean = parts => parts.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim());
          const lines = clean(plain);
          const transcripts = clean(voice.map(x => x.voice_item?.text));
          const text = [...lines, ...transcripts.filter(s => !lines.includes(s))].join('\n');
          const media = items.filter(x => x?.type === 2 || x?.type === 4);
          // Download in the gateway queue, after owner and replay checks. Keep polling for approvals.
          const loadAttachments = media.length ? () => downloadWeixinAttachments(media, this.fetcher, signal) : undefined;
          this.profile.seen = [...(this.profile.seen || []).slice(-199), id];
          if (msg.context_token) this.profile.context = msg.context_token;
          pending.push({ userId:msg.from_user_id, chatType:'single', messageId:id,
            directText:items.length === 1 && plain.length === 1 && !msg.refer_msg && !items[0].ref_msg,
            reqId:msg.context_token || '', text, loadAttachments, unsupported:!text && !loadAttachments, missingTranscript:!text && voice.length > 0 });
        }
        const changed = data.get_updates_buf && data.get_updates_buf !== this.profile.cursor;
        if (changed) this.profile.cursor = data.get_updates_buf;
        if (changed || pending.length) {
          try { await this.persist(); }
          catch (error) { Object.assign(this.profile, previous); throw error; }
        }
        if (signal.aborted) return;
        for (const message of pending) this.onMessage(message);
        if (!pending.length) await sleep(500, null, {signal});
      } catch (error) {
        if (signal.aborted) return;
        if (error.message === 'WEIXIN_EXPIRED') { this.status = 'expired'; return; }
        if (error.name === 'TimeoutError') continue;
        this.status = 'reconnecting';
        await sleep(Math.min(30000, 1000 * 2 ** Math.min(failures++, 5)), null, {signal}).catch(() => {});
      }
    }
  }
  async sendText(content, context) {
    if (this.abort.signal.aborted || this.status === 'expired') return false;
    try {
      for (const text of splitReply(content, 3500)) {
        await this.post('sendmessage', { msg:{ from_user_id:'', to_user_id:this.profile.owner,
          client_id:randomUUID(), message_type:2, message_state:2, context_token:context || undefined,
          item_list:[{ type:1, text_item:{text} }] } });
      }
      this.failed = false;
      return true;
    } catch (e) {
      if (e.message === 'WEIXIN_EXPIRED') this.status = 'expired';
      this.failed = true;
      return false;
    }
  }
  sendActive({chatId, content}) {
    return chatId === this.profile.owner && this.sendText(content, this.profile.context);
  }
  replyStream(context, _id, content, finish) {
    return finish && this.sendText(content, context);
  }
  close() { this.abort.abort(); this.status = 'idle'; }
}
