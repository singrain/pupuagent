import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const repo = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, repo), 'utf8');

test('设置页有语言开关，选项是各自语言的名字', async () => {
  const settings = await read('lib/widgets/pupu_settings.dart');
  assert.match(settings, /tr\("语言"\)/);
  // 语言名用各自语言写：找不到自己语言的人，多半也认不出用当前界面语言写的名字。
  for (const name of ['简体中文', '繁體中文', 'English', 'Español', 'Português', '日本語', '한국어']) {
    assert.ok(settings.includes(name), `缺少语言选项 ${name}`);
  }
});

test('原生弹框跟随手动设置的语言', async () => {
  const swift = await read('macos/Runner/MainFlutterWindow.swift');
  // 不跟随的话会出现“界面英文、弹框中文”的割裂。
  assert.match(swift, /static var manualLocale: String\?/);
  assert.match(swift, /manualLocale \?\? Locale\.preferredLanguages/);
  assert.match(swift, /case "setUiLocale"/);
});

test('切语言从根上改，MaterialApp 的 locale 才会跟着变', async () => {
  const main = await read('lib/main.dart');
  assert.match(main, /onLocale: _applyLocale/);
  assert.match(main, /locale: _localePreference/);
});
