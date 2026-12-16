import 'dart:ui' show Locale;

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/l10n/pupu_localizations.dart';

// Locale preference resolution: a slip shows as half the UI changing,
// or follow-system never coming back.
void main() {
  test('跟随系统时，用系统语言', () {
    PupuL10n.applyPreference('system', const [Locale('ja')]);
    expect(PupuL10n.locale, 'ja');
  });

  test('明确选了某种语言，就不再看系统', () {
    PupuL10n.applyPreference('en', const [Locale('ja')]);
    expect(PupuL10n.locale, 'en');
  });

  test('繁体中文不会被归到简体', () {
    PupuL10n.applyPreference('zh-Hant', const []);
    expect(PupuL10n.locale, 'zh-Hant');
  });

  test('系统语言是 zh-TW 时跟随成繁体', () {
    PupuL10n.applyPreference('system', const [Locale.fromSubtags(languageCode: 'zh', countryCode: 'TW')]);
    expect(PupuL10n.locale, 'zh-Hant');
  });

  test('空字符串当跟随系统，不留一个空语言', () {
    PupuL10n.applyPreference('', const [Locale('ko')]);
    expect(PupuL10n.locale, 'ko');
  });

  test('认不出的语言退回英文，而不是让界面一片原文', () {
    PupuL10n.applyPreference('klingon', const []);
    expect(PupuL10n.locale, 'en');
  });

  test('切回跟随系统能恢复系统语言', () {
    PupuL10n.applyPreference('ja', const [Locale('en')]);
    expect(PupuL10n.locale, 'ja');
    PupuL10n.applyPreference('system', const [Locale('en')]);
    expect(PupuL10n.locale, 'en');
  });
}
