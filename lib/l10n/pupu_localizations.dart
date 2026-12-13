import 'dart:convert';
import 'dart:ui';

import 'package:flutter/services.dart';

/// Shared product copy. User messages, file names and model output are never
/// passed through this catalog automatically.
class PupuL10n {
  static const supported = ['zh-Hans', 'zh-Hant', 'en', 'es', 'pt', 'ja', 'ko'];
  static String locale = 'zh-Hans';
  static Map<String, dynamic> messages = {};

  static String resolve(String raw) {
    final tag = raw.replaceAll('_', '-').toLowerCase();
    final language = tag.split('-').first;
    if (language == 'zh') {
      if (tag.split('-').contains('hans')) return 'zh-Hans';
      return tag.split('-').contains('hant') ||
              tag.split('-').any(['tw', 'hk', 'mo'].contains)
          ? 'zh-Hant'
          : 'zh-Hans';
    }
    return supported.contains(language) ? language : 'en';
  }

  static Future<void> initialize() async {
    messages = jsonDecode(
      await rootBundle.loadString('harness/remote/remote-web/localization.json'),
    ) as Map<String, dynamic>;
    followSystem(PlatformDispatcher.instance.locales);
  }

  static void followSystem(List<Locale> locales) {
    locale = resolve(locales.isEmpty ? 'en' : locales.first.toLanguageTag());
  }

  /// 按设置里的偏好决定语言：`system` 跟随系统，其余用指定语言。
  ///
  /// 这里是唯一入口。界面文字、发给 harness 的请求、原生弹框都读 [locale]，
  /// 所以只改这一处，三边一起变——分开各存一份，一定会有一边忘改。
  static void applyPreference(String preference, List<Locale> systemLocales) {
    if (preference == 'system' || preference.isEmpty) {
      followSystem(systemLocales);
      return;
    }
    locale = resolve(preference);
  }

  static bool isSetupControl(String text) {
    final normalized = text
        .trim()
        .replaceAll(RegExp(r'[.!?。！？]+$'), '')
        .toLowerCase();
    for (final source in ['取消设置', '设置模型', '更换模型']) {
      if (normalized == source) return true;
      final entry = messages[source] as Map<String, dynamic>?;
      if (entry?.values.any(
            (value) => (value as String).toLowerCase() == normalized,
          ) ==
          true) {
        return true;
      }
    }
    return false;
  }

  static String text(String source, [List<Object?> arguments = const []]) {
    final entry = messages[source] as Map<String, dynamic>?;
    final template = locale == 'zh-Hans'
        ? source
        : entry?[locale] as String? ?? entry?['en'] as String? ?? source;
    return template.replaceAllMapped(RegExp(r'\{(\d+)\}'), (match) {
      final index = int.parse(match[1]!);
      return index < arguments.length ? '${arguments[index] ?? ''}' : match[0]!;
    });
  }
}

String tr(String source, [List<Object?> arguments = const []]) =>
    PupuL10n.text(source, arguments);
