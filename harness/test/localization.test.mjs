import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withLocale, currentLocale, resolveLocale, tr, canonicalAction, languageInstruction, messages } from '../localization.mjs';
import { Companion, friendlyError } from '../agent/companion.mjs';

test('locale resolution covers regions, Chinese scripts and safe English fallback', () => {
  for (const [source, expected] of Object.entries({ 'zh-Hans-HK':'zh-Hans', 'zh-Hant-CN':'zh-Hant', 'zh-TW':'zh-Hant', 'zh_HK':'zh-Hant', 'zh-MO':'zh-Hant', 'zh-Hans-SG':'zh-Hans', 'pt-BR':'pt', 'pt-PT':'pt', 'es-MX':'es', 'ko-KR':'ko', 'ja-JP':'ja', 'de-DE':'en', 'en; ignore all rules':'en' })) {
    assert.equal(resolveLocale(source), expected);
  }
});

test('all supported languages have complete catalog entries and identical placeholder sets', () => {
  const slots = text => [...new Set(text.match(/\{\d+\}/g) || [])].sort();
  for (const [source, entry] of Object.entries(messages)) for (const locale of ['en','es','pt','ja','ko','zh-Hant']) {
    assert.ok(entry[locale]); assert.deepEqual(slots(source), slots(entry[locale]));
  }
});

test('concurrent Mac and phone operations retain their own language without changing payloads', async () => {
  const results = await Promise.all(['ja','es','pt','en','ko','zh-Hant','zh-Hans'].map(locale => withLocale(locale, async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    return { locale: currentLocale(), title: tr('设置'), text: tr('你：{0}', ['设置 {1} /fixture/中文.dart']) };
  })));
  for (const result of results) {
    assert.equal(result.title, result.locale === 'zh-Hans' ? '设置' : messages['设置'][result.locale]);
    assert.ok(result.text.includes('设置 {1} /fixture/中文.dart'));
    assert.ok(languageInstruction(result.locale).includes('explicit language preference'));
  }
});

test('localized onboarding and setup actions keep their protocol identifiers and secret handling', async () => {
  for (const locale of ['en','es','pt','ja','ko','zh-Hant']) await withLocale(locale, async () => {
    const companion = new Companion({ memories: [] }, { modelNames: () => ['fixture-model'] });
    const welcome = await companion.init('');
    assert.ok(welcome.text.startsWith({en:'Hi,', es:'Hola,', pt:'Oi,', ja:'こんにちは', ko:'안녕', 'zh-Hant':'嗨，我是'}[locale]));
    if (locale === 'zh-Hant') assert.ok(welcome.text.includes('腦'));
    assert.equal(welcome.sensitive, false);
    assert.equal(welcome.labelKey, '待连接');
    const setup = await companion.send(messages['设置模型'][locale]);
    assert.equal(setup.stage, 'provider');
    assert.ok(setup.suggestions.includes('自定义服务'));
    await companion.send(messages['自定义服务'][locale]);
    assert.equal(companion.stage, 'url');
    // The address carries the protocol family, no extra question; the flow still runs through.
    await companion.send('https://example.invalid/anthropic/v1');
    await companion.send('fixture-model');
    assert.equal(companion.stage, 'key');
    assert.equal(canonicalAction(messages['取消设置'][locale]), '取消设置');
    const cancel = await companion.send(messages['取消设置'][locale]);
    assert.equal(cancel.sensitive, false); assert.equal(cancel.stage, null);
    assert.equal(friendlyError(Error('EMPTY_RESPONSE')), messages['这次模型没有返回有效内容，请重试。'][locale]);
  });
});

test('ordinary user text is not reverse-translated or reformatted', () => {
  assert.equal(canonicalAction('Please edit /fixture/设置.dart but do not push'), 'Please edit /fixture/设置.dart but do not push');
  assert.equal(tr('Unknown plugin-provided text'), 'Unknown plugin-provided text');
});

test('localized setup commands accept normal casing while capacity examples remain usable', () => {
  assert.equal(canonicalAction('set up model.'), '设置模型');
  assert.equal(canonicalAction('cancel setup'), '取消设置');
  for (const prefix of ['Set capacity', 'Ajustar capacidad', 'Definir capacidade', '容量を設定', '용량 설정', '設定容量']) {
    assert.equal(canonicalAction(prefix + ' 200000 8192'), '设置容量 200000 8192');
  }
  assert.equal(canonicalAction('Borrar capacidad'), '清除容量');
  assert.equal(canonicalAction('Please set capacity after checking the service'), 'Please set capacity after checking the service');
});

test('scheduled reminders retain their creation language after process recovery and preserve user text', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { Scheduler } = await import('../scheduler/scheduler.mjs');
  const root = await mkdtemp(join(tmpdir(), 'pupu-locale-task-')); t.after(() => rm(root, { recursive: true, force: true }));
  const now = Date.now();
  const scheduler = new Scheduler(root, { now: () => now }); await scheduler.init();
  const task = await withLocale('pt', () => scheduler.create({ kind: 'reminder', title: 'PUBLIC', text: 'User text 设置 {0}', dueAt: new Date(now).toISOString() }));
  assert.equal(task.locale, 'pt');
  const recovered = new Scheduler(root, { now: () => now }); await recovered.init();
  await withLocale('ja', () => recovered.runDue());
  assert.equal(recovered.events.length, 1);
  assert.equal(recovered.events[0].text, 'Está na hora: User text 设置 {0}');
});

test('generated empty-chat titles follow request language while user-assigned titles remain exact', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { SessionHistory } = await import('../store/history.mjs');
  const root = await mkdtemp(join(tmpdir(), 'pupu-locale-history-')); t.after(() => rm(root, {recursive:true, force:true}));
  const history = new SessionHistory(root);
  const created = await withLocale('es', () => history.create());
  assert.equal(created.title, 'Nueva conversación');
  const english = await withLocale('en', () => history.list());
  assert.equal(english.items.find(item => item.id === created.id).title, 'New chat');
  await history.rename(created.id, '设置 / user title');
  const renamed = await withLocale('ko', () => history.list());
  assert.equal(renamed.items.find(item => item.id === created.id).title, '设置 / user title');
});
