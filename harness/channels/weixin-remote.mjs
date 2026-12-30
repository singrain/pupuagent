import { tr } from '../localization.mjs';

// Direct owner text only. Model output, quoted media and voice transcripts never reach this
// matcher, so a broadened natural-language intent still cannot publish a listener on its own.
const squish = value => String(value ?? '').replace(/[ \t\u3000]+/g, '');
const OPEN_TARGET = /(?:远程(?:连接|访问|控制)?|网页(?:连接|访问)|手机(?:远程)?(?:连接|访问)|配对码|匹配码)/;
const EXPLAIN = /(?:解释|原理|为什么|为啥|是什么|什么意思|怎么用|怎么理解|教程|文档|介绍|区别|知道|了解|风险|安全吗|会不会|能不能用|(?:远程|远端)(?:mcp|模型|服务|服务器|电脑|桌面))/i;
const CLOSE_PATTERNS = [
  /^\/remoteoff$/i,
  /^(?:请|麻烦|帮我|给我)?(?:把|将)?(?:临时|远程)?(?:连接|访问)?(?:关闭|关掉|关了|停掉|停止|断开)(?:一下|下|掉|了|吧)?[。！!]?$/,
  /^(?:请|麻烦|帮我|给我)?(?:关闭|关掉|停止|断开)(?:一下|下)?(?:临时|远程)?(?:连接|访问)[。！!]?$/,
];
const BARE_OPEN = /^(?:请|麻烦|帮我|给我)?(?:远程(?:连接|访问|控制)?(?:一下|下)?|网页(?:连接|访问)(?:一下|下)?|手机(?:远程)?(?:连接|访问)(?:一下|下)?)[。！!？?]?$/;
const OPEN_DIRECT = [
  /^(?:请|麻烦)?(?:帮我|给我)?(?:把|将)?(?:打开|开启|开一下|开下|开个|开一个|启动|开)(?:一下|下|个|一个)?(?:远程(?:连接|访问)?|网页(?:连接|访问)|手机(?:远程)?(?:连接|访问))[。！!]?$/,
  /^(?:请|麻烦)?(?:帮我|给我)?(?:把|将)?(?:远程(?:连接|访问)?|网页(?:连接|访问)|手机(?:远程)?(?:连接|访问))(?:给我)?(?:打开|开启|开一下|开下|开个|开一个|启动|开)(?:一下|下|吧|呗)?[。！!]?$/,
  /^(?:请|麻烦)?(?:帮我|给我|发我|发给我|发一下|发个|提供|生成|获取|查看)(?:一下|下|个|一个)?(?:远程(?:连接|访问)?的?|网页(?:连接|访问)?的?|手机(?:连接|访问)?的?)?(?:地址|链接|配对码|匹配码|二维码)(?:和|与|及|、)?(?:配对码|匹配码)?[。！!？?]?$/,
];

export function remoteIntent(text) {
  const raw = String(text ?? '').trim();
  const compact = squish(raw);
  if (!compact) return null;
  if (CLOSE_PATTERNS.some(pattern => pattern.test(compact))) return 'close';
  if (/^\/remote$/i.test(raw)) return 'open';
  if (EXPLAIN.test(compact)) return null;
  if (BARE_OPEN.test(compact)) return 'open';
  if (OPEN_DIRECT.some(pattern => pattern.test(compact))) return 'open';
  const ask = /(?:帮我|帮忙|麻烦|请|给我|发我|发给我|发一下|发个|提供|生成|获取|查看|我要|我想|我需要|要一个|怎么开|如何开|怎样开|怎么打开|如何打开|能不能|可不可以)/;
  const action = /(?:打开|开启|开|启动|连|连接|访问|发|给)/;
  return OPEN_TARGET.test(compact) && ask.test(compact) && action.test(compact) ? 'open' : null;
}

export function weixinRemote(remote) {
  let pending;
  let issued;
  return (message, bot, current) => {
    if (!message.directText || !remote.headless) return false;
    const intent = remoteIntent(message.text);
    if (!intent) return false;
    const close = intent === 'close';
    const send = content => current() && bot.sendText(content, message.reqId);
    if (pending && !close) return true;
    async function reply() {
      if (!current()) return;
      if (close) {
        if (!remote.temporary) return send(tr('当前没有临时连接。固定地址不受影响。'));
        remote.setURL('');
        if (issued && remote.code === issued) remote.code = null;
        await remote.persist();
        return send(tr('已关闭临时连接。已配对的设备仍保留。'));
      }
      const creating = !remote.publicURL && !remote.temporary;
      if (remote.status().reconnecting) return send(tr('远程连接暂时不可用，请稍后重试或检查 cloudflared。'));
      let delivered = false;
      let code;
      try {
        if (creating) await remote.temporaryURL();
        if (!current() || !remote.publicURL) return;
        const url = remote.publicURL;
        code = issued = remote.pairing().code;
        delivered = await send([url, tr('配对码 {0}，5 分钟内有效，仅可使用一次。配对后可管理这台 Pupu，请勿转发。', [code]),
          ...(remote.temporary ? [tr('这是临时公网地址。发送「关闭临时连接」可关闭。')] : [])].join('\n'));
      } finally {
        if (!delivered) {
          if (code && remote.code === code) remote.code = null;
          if (creating && remote.temporary) {
            remote.setURL('');
            await remote.persist();
          }
        }
      }
    }
    // Never drop a close while the previous reply is still being delivered.
    const operation = (pending ? pending.then(reply) : reply())
      .catch(() => send(tr('远程连接暂时不可用，请稍后重试或检查 cloudflared。')))
      .catch(() => { bot.failed = true; })
      .finally(() => { if (pending === operation) pending = null; });
    pending = operation;
    return true;
  };
}
