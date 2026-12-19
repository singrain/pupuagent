import { constants, lstat, open, realpath } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { parse } from 'parse5';

// A registered directory may also be a project checkout. Only follow local web
// dependencies of its entry, never a path requested by the browser.
const types = new Map(Object.entries({
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', csv: 'text/csv', tsv: 'text/tab-separated-values',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml',
  webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
}));
// Documents are included only when the page offers an explicit download.
const downloadTypes = new Set(['txt','md','pdf','xlsx','docx','pptx','zip','ics']);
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

export async function spaceBundle(directory) {
  if (!(await lstat(directory)).isDirectory()) throw Error('SPACE_UNAVAILABLE');
  const root = await realpath(directory);
  const storageKeys = new Set();
  const files = [], queue = new Set(['index.html']);
  let remaining = maxBytes, incomplete = false;
  let landing;
  const scriptPages = new Map();
  function add(raw, relativeTo = 'index.html', purpose = 'asset', page = relativeTo) {
    if (!raw || /^(?:[#?]|[a-z][\w+.-]*:|\/\/)/i.test(raw)) return;
    let name;
    try { name = decodeURIComponent(raw.split(/[?#]/)[0]); } catch { return; }
    const path = posix.join(name.startsWith('/') ? '' : posix.dirname(relativeTo), name.replace(/^\/+/, ''));
    if (path.length > 512 || /[\\:\x00-\x1f]/.test(path) ||
        path.split('/').some(s => !s || s.startsWith('.') || /^(pupu\.json|node_modules)$/i.test(s))) return;
    const ext = posix.extname(path).slice(1).toLowerCase();
    if (!types.has(ext) && !(purpose === 'download' && downloadTypes.has(ext))) return;
    if (types.get(ext) === 'text/html' && purpose !== 'page') return;
    if (queue.size >= 160) { incomplete = true; return; }
    if (types.get(ext) === 'text/javascript') {
      if (!scriptPages.has(path)) scriptPages.set(path, new Set());
      scriptPages.get(path).add(page);
    }
    queue.add(path);
    return path;
  }
  function styles(text, path) {
    for (const m of text.matchAll(/(?:url\(\s*|@import\s+)["']?([^"')\s]+)/gi)) add(m[1], path);
  }
  function scripts(text, path, documents) {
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
    for (const m of text.matchAll(/\b(?:import\s*(?:\(\s*)?|from\s+|new\s+URL\(\s*)['"]([^'"\n]+)['"]/g)) {
      for (const page of documents) add(m[1], path, 'asset', page);
    }
    for (const m of text.matchAll(/\b(?:fetch\s*\(\s*|\.src\s*=\s*|(?:d3\.)?(?:csv|tsv|json)\s*\(\s*)["'\x60]([^"'\x60\n]+)["'\x60]/g)) {
      for (const page of documents) add(m[1], page);
    }
  }
  function entry(html, path) {
    const stack = [parse(html)];
    while (stack.length) {
      const node = stack.pop();
      const attrs = Object.fromEntries((node.attrs || []).map(a => [a.name, a.value]));
      if (['img', 'script', 'source'].includes(node.tagName)) add(attrs.src, path);
      if (node.tagName === 'link' && /stylesheet|icon|preload/i.test(attrs.rel || '')) add(attrs.href, path);
      if (node.tagName === 'iframe' && /\.html?(?:[?#]|$)/i.test(attrs.src || '')) add(attrs.src, path, 'page');
      if (node.tagName === 'image') add(attrs.href, path);
      // A registered dashboard may use a tiny index.html redirect. Never follow
      // a network destination or let the browser navigate the sandbox itself.
      if (path === 'index.html' && node.tagName === 'meta' && attrs['http-equiv']?.toLowerCase() === 'refresh') {
        const match = attrs.content?.match(/^\s*0\s*;\s*url\s*=\s*['"]?([^'"]+?\.html?)['"]?\s*$/i);
        if (match) landing = add(match[1], path, 'page');
      }
      if (node.tagName === 'a' || node.tagName === 'area') {
        const linked = attrs.href || '';
        if (/\.html?(?:[?#]|$)/i.test(linked)) add(linked, path, 'page');
        else if (Object.hasOwn(attrs, 'download')) add(linked, path, 'download');
      }
      if (attrs.style) styles(attrs.style, path);
      if (node.tagName === 'style') styles(node.childNodes[0]?.value || '', path);
      if (node.tagName === 'script') scripts(node.childNodes[0]?.value || '', path, [path]);
      for (const child of node.childNodes || []) stack.push(child);
    }
  }
  // Visit linked pages first. A shared script's relative fetch() is resolved
  // against every containing document, while import paths use the script URL.
  const visited = new Set();
  while (visited.size < queue.size) {
    const pending = [...queue].filter(path => !visited.has(path));
    const path = pending.find(path => /\.html?$/i.test(path)) || pending[0];
    visited.add(path);
    const mime = types.get(posix.extname(path).slice(1).toLowerCase()) || 'application/octet-stream';
    let data;
    try { data = await readAsset(root, path, remaining); }
    catch (error) {
      if (path === 'index.html') throw error;
      incomplete = true; continue;
    }
    remaining -= data.length;
    files.push({ path, mime, base64: data.toString('base64') });
    if (mime === 'text/html') entry(data.toString('utf8'), path);
    if (mime === 'text/css') styles(data.toString('utf8'), path);
    if (mime === 'text/javascript') scripts(data.toString('utf8'), path, scriptPages.get(path));
  }
  const entryPath = files.find(f => f.path === landing && f.mime === 'text/html')?.path;
  return { files, incomplete, storageKeys: [...storageKeys], ...(entryPath && {entryPath}) };
}
