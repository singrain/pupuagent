import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';

export const supportedLocales = ['zh-Hans', 'zh-Hant', 'en', 'es', 'pt', 'ja', 'ko'];
export function resolveLocale(raw = 'en') {
  const tag = String(raw).replaceAll('_', '-').toLowerCase();
  const language = tag.split('-')[0];
  if (language === 'zh' && tag.split('-').includes('hans')) return 'zh-Hans';
  if (language === 'zh') return tag.split('-').includes('hant') || tag.split('-').some(x => ['tw', 'hk', 'mo'].includes(x)) ? 'zh-Hant' : 'zh-Hans';
  return supportedLocales.includes(language) ? language : 'en';
}
export const messages = JSON.parse(readFileSync(new URL('./remote/remote-web/localization.json', import.meta.url), 'utf8'));
const context = new AsyncLocalStorage();
let systemLocale = resolveLocale(process.env.PUPU_LOCALE || 'zh-Hans');
export const setSystemLocale = value => { systemLocale = resolveLocale(value); };
export const currentLocale = () => context.getStore() || systemLocale;
export const withLocale = (locale, operation) => context.run(resolveLocale(locale || currentLocale()), operation);
export function tr(source, args = [], locale = currentLocale()) {
  const template = locale === 'zh-Hans' ? source : messages[source]?.[locale] || messages[source]?.en || source;
  return template.replace(/\{(\d+)\}/g, (whole, index) => index < args.length ? String(args[index] ?? '') : whole);
}
export function languageInstruction(locale = currentLocale()) {
  const names = { 'zh-Hans': 'Simplified Chinese', 'zh-Hant': 'Traditional Chinese', en: 'English', es: 'Spanish', pt: 'Portuguese', ja: 'Japanese', ko: 'Korean' };
  return `Default reply language: ${names[resolveLocale(locale)]}. Respect the user's explicit language preference and the language of their latest message. Preserve Pupu's personality. Never translate code, paths, identifiers or quoted source text unless asked.`;
}
// Only explicit product commands are normalized; arbitrary user text stays intact.
export function canonicalAction(text) {
  const normalized = text.trim().replace(/[.!?。！？]+$/u, '').toLowerCase();
  for (const prefix of ['Set capacity', 'Ajustar capacidad', 'Definir capacidade', '容量を設定', '용량 설정', '設定容量']) {
    if (normalized.startsWith(prefix.toLowerCase() + ' ')) {
      const numbers = text.trim().slice(prefix.length).trim();
      if (/^\d{4,}(?:\s+\d{2,6})?$/.test(numbers)) return `设置容量 ${numbers}`;
    }
  }
  for (const [source, names] of Object.entries({
    '查看容量': ['Capacity', 'View capacity', 'Ver capacidad', 'Ver capacidade', '容量を見る', '용량 보기', '查看容量'],
    '清除容量': ['Clear capacity', 'Borrar capacidad', 'Limpar capacidade', '容量を解除', '용량 해제', '清除容量'],
  })) if (names.some(name => name.toLowerCase() === normalized)) return source;

  for (const source of ['设置模型', '更换模型', '取消设置', '有哪些模型', '自定义服务', '计划', '休息一下', '查看记忆', '查看任务', '我的能力', '授权文件夹', '取消文件授权']) {
    if (normalized === source.toLowerCase() || Object.values(messages[source] || {}).some(value => value.toLowerCase() === normalized)) return source;
  }
  return text;
}
