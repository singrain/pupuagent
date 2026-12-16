import { createDecipheriv, randomUUID } from 'node:crypto';
import { documentMime, inboundAttachments, MAX_PICTURES, MAX_PICTURE_BYTES, MAX_PICTURE_TOTAL } from '../store/inbound-attachments.mjs';

const cdn = 'https://novac2c.cdn.weixin.qq.com';
function downloadURL(media) {
  if (media?.full_url) {
    const url = new URL(media.full_url);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        (url.origin === cdn || url.hostname.endsWith('.cdn.weixin.qq.com'))) return url.href;
  }
  if (!media?.encrypt_query_param) throw Error('MEDIA_DOWNLOAD');
  return cdn + '/c2c/download?encrypted_query_param=' + encodeURIComponent(media.encrypt_query_param);
}

async function download(media, limit, fetcher, signal) {
  try {
    // CDN requests never carry the bot token. Bound the stream even without Content-Length.
    const response = await fetcher(downloadURL(media), {redirect:'error', signal});
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      throw Error(response.ok && response.body ? 'ATTACHMENT_TOO_LARGE' : 'MEDIA_DOWNLOAD');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw Error('ATTACHMENT_TOO_LARGE');
      chunks.push(chunk);
    }
    if (!size) throw Error('MEDIA_DOWNLOAD');
    return Buffer.concat(chunks, size);
  } catch (error) {
    throw Error(error.message === 'ATTACHMENT_TOO_LARGE' ? error.message : 'MEDIA_DOWNLOAD');
  }
}

function decrypt(bytes, item, image) {
  try {
    if (image && !item.aeskey && !item.media.aes_key) return bytes;
    let key = image && item.aeskey ? Buffer.from(item.aeskey, 'hex') : Buffer.from(item.media.aes_key, 'base64');
    // Weixin encodes either raw key bytes or their hexadecimal representation.
    if (key.length === 32 && /^[a-f0-9]{32}$/i.test(key.toString())) key = Buffer.from(key.toString(), 'hex');
    const decipher = createDecipheriv('aes-128-ecb', key, null);
    return Buffer.concat([decipher.update(bytes), decipher.final()]);
  } catch {
    throw Error('MEDIA_DECRYPT');
  }
}

function imageFormat(bytes) {
  const head = bytes.subarray(0,12).toString('hex');
  if (head.startsWith('89504e470d0a1a0a')) return 'png';
  if (head.startsWith('ffd8ff')) return 'jpeg';
  if (head.startsWith('47494638')) return 'gif';
  if (/^52494646.{8}57454250/.test(head)) return 'webp';
  throw Error('MEDIA_TYPE');
}

export async function downloadWeixinAttachments(items, fetcher, parent) {
  if (items.length > MAX_PICTURES) throw Error('ATTACHMENT_TOO_LARGE');
  const signal = AbortSignal.any([parent, AbortSignal.timeout(45000)]);
  const files = [];
  let remaining = MAX_PICTURE_TOTAL;
  for (const part of items) {
    const image = part.type === 2;
    const item = image ? part.image_item : part.file_item;
    const name = image ? '' : String(item?.file_name || '').split(/[\\/]/).pop();
    const document = documentMime(name);
    if (!image && !document && !/\.(png|jpe?g|webp|gif)$/i.test(name)) throw Error('MEDIA_TYPE');
    const limit = Math.min(remaining, document === 'text/plain' ? 256 * 1024 : MAX_PICTURE_BYTES);
    if (!limit || Number(item?.len) > limit) throw Error('ATTACHMENT_TOO_LARGE');
    const encrypted = await download(item?.media, limit + 16, fetcher, signal);
    const bytes = decrypt(encrypted, item, image);
    if (bytes.length > limit) throw Error('ATTACHMENT_TOO_LARGE');
    remaining -= bytes.length;
    const format = !document && imageFormat(bytes);
    files.push({ id:randomUUID(), name:name || '微信图片.' + format,
      mime:document || 'image/' + format, bytesBase64:bytes.toString('base64') });
  }
  return inboundAttachments(files);
}
