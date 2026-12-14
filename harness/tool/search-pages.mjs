import { currentLocale } from '../localization.mjs';

const markets = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', ja: 'ja-JP', ko: 'ko-KR',
  en: 'en-US', es: 'es-ES', pt: 'pt-BR' };

export function searchPageUrl(backend, query) {
  const params = new URLSearchParams({ q: query });
  if (backend === 'DuckDuckGo') return 'https://html.duckduckgo.com/html/?' + params;
  const locale = currentLocale();
  const language = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(query) ? 'ja'
    : /\p{Script=Hangul}/u.test(query) ? 'ko'
    : /\p{Script=Han}/u.test(query) ? (locale === 'zh-Hant' ? locale : 'zh-Hans')
    : ['pt', 'es'].includes(locale) ? locale : 'en';
  const market = markets[language];
  params.set('setlang', market);
  params.set('cc', market.slice(-2).toLowerCase());
  return 'https://www.bing.com/search?' + params;
}

const attr = (node, name) => node.attrs?.find(a => a.name === name)?.value;
const hasClass = (node, name) => attr(node, 'class')?.split(/\s+/).includes(name);
function* walk(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (['script', 'style', 'template', 'noscript'].includes(node.tagName)) continue;
    yield node;
    for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
}
function plain(node) {
  if (!node) return '';
  let value = '';
  for (const part of walk(node)) if (part.nodeName === '#text') value += part.value;
  return value.replace(/\s+/g, ' ').trim();
}

// Decode result links locally. Never visit redirectors or result URLs here.
function destination(href, duck) {
  if (!href || href.length > 8192) return null;
  try {
    let url = new URL(href, duck ? 'https://html.duckduckgo.com/' : 'https://www.bing.com/');
    const own = duck ? /(^|\.)duckduckgo\.com$/ : /(^|\.)bing\.com$/;
    if (own.test(url.hostname)) {
      if (duck && url.pathname === '/l/') url = new URL(url.searchParams.get('uddg'));
      else if (!duck && url.pathname === '/ck/a') {
        const encoded = url.searchParams.get('u');
        if (!encoded?.startsWith('a1')) return null;
        url = new URL(Buffer.from(encoded.slice(2), 'base64url').toString('utf8'));
      } else return null;
    }
    if (own.test(url.hostname) || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return null;
    return url.href.length <= 2048 ? url.href : null;
  } catch { return null; }
}

export async function parseSearchPage(backend, html) {
  if (/anomaly-modal|challenge-form|id=["']b_captcha|<title>\s*(?:captcha|just a moment|verify you are human)/i.test(html)) {
    throw new Error('SEARCH_CHALLENGE');
  }
  // Only load the HTML parser on fallback, not at app startup or for native/Exa searches.
  const { parse } = await import('parse5');
  const duck = backend === 'DuckDuckGo';
  const results = [], seen = new Set();
  for (const node of walk(parse(html))) {
    if (duck ? !hasClass(node, 'result') || hasClass(node, 'result--ad')
      : node.tagName !== 'li' || !hasClass(node, 'b_algo')) continue;
    const parts = Array.from(walk(node));
    const link = parts.find(n => n.tagName === 'a' &&
      (duck ? hasClass(n, 'result__a') : n.parentNode?.tagName === 'h2'));
    if (!link) continue;
    const url = destination(attr(link, 'href'), duck);
    const title = plain(link).slice(0, 300);
    if (!url || !title || seen.has(url)) continue;
    seen.add(url);
    const excerpt = parts.find(n => duck ? hasClass(n, 'result__snippet') : n.tagName === 'p');
    results.push({ title, url, snippet: plain(excerpt).slice(0, 600) });
    if (results.length === 5) break;
  }
  if (!results.length) throw new Error('SEARCH_EMPTY_RESULTS');
  return results;
}
