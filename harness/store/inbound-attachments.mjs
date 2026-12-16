const failure = (code, status = 400) => Object.assign(new Error(code), { status });

export function documentMime(name) {
  const document = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[name.split('.').pop().toLowerCase()];
  const text = /\.(txt|md|markdown|csv|tsv|jsonl?|xml|ya?ml|log|ini|toml|conf|srt|vtt|tex|py|m?js|tsx?|swift|dart|java|kt|c|h|cpp|cs|go|rs|rb|php|sh|sql|css|html?)$/i.test(name);
  return text ? 'text/plain' : typeof document === 'string' ? document : null;
}

// 手机发图：一条消息最多带 5 张、合计 20MB，和引擎里的 LIMITS 同一个口径。
// 这里只做粗筛（形状 + 大小），能不能真用由引擎再判一次：它是唯一一处决定
// 「这张图到底进不进模型」的地方，手机上另写一套判断只会两边不一致。
export const MAX_PICTURES = 5;
export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
export const MAX_PICTURE_TOTAL = 20 * 1024 * 1024;
// base64 比原字节多三分之一，再加上文字和 JSON 本身的余量。
export const MAX_SEND_BODY = Math.ceil(MAX_PICTURE_TOTAL * 4 / 3) + 300000;

/// 手机上带上来的是字节，不是路径：那边的文件系统跟这台 Mac 没有关系。
export function inboundAttachments(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_PICTURES) throw failure('ATTACHMENT_INVALID');
  const accepted = [];
  let total = 0;
  for (const item of value) {
    const name = item && typeof item.name === 'string' ? item.name.replace(/[\u0000-\u001f/\\]/g, '_').slice(-120) : '';
    const mime = item && typeof item.mime === 'string' ? item.mime : '';
    const raw = item && typeof item.bytesBase64 === 'string' ? item.bytesBase64 : '';
    const image = /^image\/[a-z0-9.+-]{1,40}$/i.test(mime);
    const expected = documentMime(name);
    const text = !image && expected === 'text/plain';
    const document = !text && expected;
    if ((!image && (!expected || expected !== mime)) || !raw || raw.length % 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw failure('ATTACHMENT_INVALID');
    const size = raw.length * 3 / 4 - (raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0);
    if (text && size > 256 * 1024) throw failure('ATTACHMENT_TOO_LARGE', 413);
    if (!image && document) {
      const prefix = Buffer.from(raw.slice(0, 12), 'base64');
      if (!prefix.subarray(0, mime === 'application/pdf' ? 5 : 4).equals(
        mime === 'application/pdf' ? Buffer.from('%PDF-') : Buffer.from([80, 75, 3, 4]))) throw failure('ATTACHMENT_INVALID');
    }
    total += size;
    if (size > MAX_PICTURE_BYTES || total > MAX_PICTURE_TOTAL) throw failure('ATTACHMENT_TOO_LARGE', 413);
    accepted.push({ name: name || '照片', mime, bytesBase64: raw,
      ...(typeof item.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(item.id) ? { id: item.id } : {}) });
  }
  return accepted;
}

export async function extractInboundDocuments(files, requestHost, check = () => {}) {
  // Parse only uploaded bytes. Never accept a remote file path or browser-supplied extraction.
  for (const file of files) {
    const kind = file.name.match(/\.(pdf|docx|xlsx)$/i)?.[1].toLowerCase();
    if (!kind || file.mime.startsWith('image/')) continue;
    const extracted = await requestHost('remoteDocumentText', { kind, bytesBase64: file.bytesBase64 });
    for (const key of [kind + 'Text', kind + 'TextError']) {
      if (typeof extracted?.[key] === 'string') file[key] = extracted[key];
    }
    check();
  }
}
