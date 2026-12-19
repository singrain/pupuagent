import { tr } from '../localization.mjs';

// Exact text only. Neither model output, quoted media nor voice transcripts can publish a listener.
const open = /^(?:请|麻烦)?(?:帮我|给我发一下|给我|发我)?(?:打开|获取|开启|发一下|发个|查看)?(?:网页)?远程连接(?:的?(?:地址|链接)(?:和|与|及|、)?)?(?:配对码|匹配码)?[。！!？?]?$/u;

export function weixinRemote(remote) {
  let pending;
  let issued;
  return (message, bot, current) => {
    if (!message.directText || !remote.headless) return false;
    const text = message.text.replace(/[ \t]/g, '');
    const close = /^(?:关闭临时(?:远程)?连接|关闭远程连接|\/remote off)$/.test(message.text.trim());
    const explicit = /打开|开启|获取|给我|发我|发一下|发个|配对码|匹配码/.test(text);
    if (!close && text !== '/remote' && !(explicit && open.test(text))) return false;
    const send = content => current() && bot.sendText(content, message.reqId);
    if (pending && !close) return true;
    async function reply() {
      if (!current()) return;
      if (close) {
        if (!remote.temporary) return send(tr('当前没有临时连接。固定地址不受影响。'));
        remote.tunnel.stop();
        remote.temporary = false;
        if (issued && remote.code === issued) remote.code = null;
        await remote.persist();
        return send(tr('已关闭临时连接。已配对的设备仍保留。'));
      }
      const creating = !remote.publicURL;
      let delivered = false;
      let code;
      try {
        if (creating) await remote.temporaryURL();
        if (!current() || !remote.publicURL) return;
        const url = remote.publicURL;
        code = issued = remote.pairing(false).code;
        delivered = await send([url, tr('普通配对码 {0}，5 分钟内有效，仅可使用一次。请勿转发。', [code]),
          ...(remote.temporary ? [tr('这是临时公网地址。发送「关闭临时连接」可关闭。')] : [])].join('\n'));
      } finally {
        if (!delivered) {
          if (code && remote.code === code) remote.code = null;
          if (creating && remote.temporary) {
            remote.tunnel.stop();
            remote.temporary = false;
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
