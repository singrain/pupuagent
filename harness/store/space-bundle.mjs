import { constants, lstat, open, realpath } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { parse } from 'parse5';
import { readPublicImage } from '../tool/network.mjs';

// A registered directory may also be a project checkout. Only follow local web
// dependencies of its entry, never a path requested by the browser.
const types = new Map(Object.entries({
  html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', csv: 'text/csv', tsv: 'text/tab-separated-values',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml',
  webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
}));
const maxBytes = 16 * 1024 * 1024;

async function readAsset(root, path, budget) {
  let filename = root;
  for (const part of path.split('/')) {
    filename = join(filename, part);
    if ((await lstat(filename)).isSymbolicLink()) throw Error('SPACE_UNAVAILABLE');
  }
  if (await realpath(filename) !== filename) throw Error('SPACE_UNAVAILABLE');
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > budget) throw Error('SPACE_UNAVAILABLE');
    const data = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(data, 0, info.size, 0);
    if (info.size !== bytesRead) throw Error('SPACE_UNAVAILABLE');
    return data;
  } finally { await file.close(); }
}

// Only the copy sent to the paired device changes. News cards use these
// values as dynamic CSS backgrounds, beyond the static HTML asset pass.
async function newsImages(files, remaining, loadImage) {
  const targets = [];
  const urls = new Set();
  for (const file of files) {
    if (file.mime !== 'application/json' || file.base64.length > 1024 * 1024) continue;
    const original = Buffer.from(file.base64, 'base64');
    let data;
    try { data = JSON.parse(original); } catch { continue; }
    if (!Array.isArray(data?.news)) continue;
    const cards = data.news.filter(n => typeof n?.image === 'string' && /^https:\/\//i.test(n.image));
    if (!cards.length) continue;
    for (const card of cards) {
      if (urls.size < 12 && card.image.length <= 2048) urls.add(card.image);
    }
    targets.push({ file, original, data, cards });
  }
  if (!targets.length) return;

  const images = new Map();
  let downloadBudget = remaining;
  const signal = AbortSignal.timeout(5000);
  const queue = [...urls];
  async function worker() {
    while (queue.length && !signal.aborted && downloadBudget > 0) {
      const url = queue.shift();
      try {
        const { mime, bytes } = await loadImage(url, signal);
        if (signal.aborted || bytes.length > downloadBudget) continue;
        const image = 'data:' + mime + ';base64,' + bytes.toString('base64');
        if (image.length <= downloadBudget) {
          images.set(url, image);
          downloadBudget -= image.length;
        }
      } catch { /* The space supplies its normal no-image placeholder. */ }
    }
  }
  await Promise.race([
    Promise.all(Array.from({ length: 4 }, worker)),
    new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })),
  ]);
  for (const { file, original, data, cards } of targets) {
    // A repeated URL is fetched once but costs space for every inline copy.
    let available = remaining;
    for (const card of cards) {
      const image = images.get(card.image);
      card.image = image && image.length <= available ? image : '';
      available -= card.image.length;
    }
    try {
      const copy = Buffer.from(JSON.stringify(data));
      if (copy.length > original.length + remaining) continue;
      file.base64 = copy.toString('base64');
      remaining -= copy.length - original.length;
    } catch { /* Keep the original JSON if it cannot be serialized. */ }
  }
}

export async function spaceBundle(directory, loadImage = readPublicImage) {
  if (!(await lstat(directory)).isDirectory()) throw Error('SPACE_UNAVAILABLE');
  const root = await realpath(directory);
  const storageKeys = new Set();
  const files = [], queue = new Set(['index.html']);
  let remaining = maxBytes, incomplete = false;
  function add(raw, relativeTo = 'index.html') {
    if (!raw || /^(?:[#?]|[a-z][\w+.-]*:|\/\/)/i.test(raw)) return;
    let name;
    try { name = decodeURIComponent(raw.split(/[?#]/)[0]); } catch { return; }
    const path = posix.join(name.startsWith('/') ? '' : posix.dirname(relativeTo), name.replace(/^\/+/, ''));
    if (path.length > 512 || /[\\:\x00-\x1f]/.test(path) ||
        path.split('/').some(s => !s || s.startsWith('.') || /^(pupu\.json|node_modules)$/i.test(s))) return;
    const ext = posix.extname(path).slice(1).toLowerCase();
    if (!types.has(ext) || ext === 'html') return;
    if (queue.size >= 160) { incomplete = true; return; }
    queue.add(path);
  }
  function styles(text, path) {
    for (const m of text.matchAll(/(?:url\(\s*|@import\s+)["']?([^"')\s]+)/gi)) add(m[1], path);
  }
  function scripts(text, path) {
    // Only keys declared by the space itself. The remote query cannot request
    // storage by name or enumerate the origin.
    if (text.includes('localStorage')) {
      const names = new Map();
      for (const m of text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*['"]([^'"\r\n]{1,120})['"]/g)) {
        if (names.size >= 512) break;
        names.set(m[1], m[2]);
      }
      for (const m of text.matchAll(/\blocalStorage\s*\.\s*getItem\(\s*(?:['"]([^'"\r\n]{1,120})['"]|([\w$]+))\s*\)/g)) {
        const key = m[1] || names.get(m[2]);
        if (key && storageKeys.size < 32) storageKeys.add(key);
      }
    }
    for (const m of text.matchAll(/\b(?:import\s*(?:\(\s*)?|from\s+|new\s+URL\(\s*)['"]([^'"\n]+)['"]/g)) add(m[1], path);
    for (const m of text.matchAll(/\b(?:fetch\s*\(\s*|\.src\s*=\s*|(?:d3\.)?(?:csv|tsv|json)\s*\(\s*)["'\x60]([^"'\x60\n]+)["'\x60]/g)) add(m[1]);
  }
  function entry(html) {
    const stack = [parse(html)];
    while (stack.length) {
      const node = stack.pop();
      const attrs = Object.fromEntries((node.attrs || []).map(a => [a.name, a.value]));
      if (['img', 'script', 'source'].includes(node.tagName)) add(attrs.src);
      if (node.tagName === 'link' && /stylesheet|icon|preload/i.test(attrs.rel || '')) add(attrs.href);
      if (node.tagName === 'image') add(attrs.href);
      if (attrs.style) styles(attrs.style, 'index.html');
      if (node.tagName === 'style') styles(node.childNodes[0]?.value || '', 'index.html');
      if (node.tagName === 'script') scripts(node.childNodes[0]?.value || '', 'index.html');
      for (const child of node.childNodes || []) stack.push(child);
    }
  }
  for (const path of queue) {
    const mime = types.get(posix.extname(path).slice(1).toLowerCase());
    let data;
    try { data = await readAsset(root, path, remaining); }
    catch (error) {
      if (path === 'index.html') throw error;
      incomplete = true; continue;
    }
    remaining -= data.length;
    files.push({ path, mime, base64: data.toString('base64') });
    if (path === 'index.html') entry(data.toString('utf8'));
    if (mime === 'text/css') styles(data.toString('utf8'), path);
    if (mime === 'text/javascript') scripts(data.toString('utf8'), path);
  }
  await newsImages(files, remaining, loadImage);
  return { files, incomplete, storageKeys: [...storageKeys] };
}
