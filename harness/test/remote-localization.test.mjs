import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
const catalog = JSON.parse(readFileSync(new URL('../remote/remote-web/localization.json', import.meta.url), 'utf8'));
const script = readFileSync(new URL('../remote/remote-web/app.js', import.meta.url), 'utf8');
const helper = script.slice(0, script.indexOf('const $ ='));

test('real browser localization updates declared UI only, using each device language', async () => {
  let language = 'en-US';
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get language() { return language; }, get languages() { return [language]; } } });
  const label = { dataset: { l10n: '设置' }, textContent: '设置' };
  const input = { dataset: { l10nPlaceholder: '跟 pupu 说句话…' }, placeholder: '' };
  const aria = { dataset: { l10nLabel: '消息' }, setAttribute: (key, value) => { aria[key] = value; } };
  const message = { textContent: '设置 {0} /fixture/中文.md' };
  const agent = { textContent: '' };
  globalThis.document = { documentElement: {}, getElementById: id => id === 'agentName' ? agent : null, querySelectorAll: selector => ({ '[data-l10n]': [label], '[data-l10n-placeholder]': [input], '[data-l10n-label]': [aria] })[selector] };
  globalThis.fetch = async url => { assert.equal(url, '/localization.json'); return { ok: true, json: async () => catalog }; };
  const app = new Function(`${helper}; return { loadLanguage, tr };`)();
  for (const [raw, locale] of [['en-US','en'],['es-MX','es'],['pt-BR','pt'],['ja-JP','ja'],['ko-KR','ko'],['zh-TW','zh-Hant'],['zh-CN','zh-Hans'],['fr-FR','en']]) {
    language = raw; await app.loadLanguage();
    assert.equal(document.documentElement.lang, locale);
    assert.equal(document.title, agent.textContent ? '工作机 · Pupu' : app.tr('Pupu · 随身陪伴'));
    agent.textContent = '工作机';
    assert.equal(label.textContent, locale === 'zh-Hans' ? '设置' : catalog['设置'][locale]);
    assert.equal(aria['aria-label'], locale === 'zh-Hans' ? '消息' : catalog['消息'][locale]);
    assert.equal(message.textContent, '设置 {0} /fixture/中文.md');
    assert.ok(app.tr('你：{0}', [message.textContent]).includes(message.textContent));
  }
});
