import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/ui/pupu_ui.dart';

/// Dark mode is not an inversion: check properties — the palettes differ, dark is
/// darker, text reads on its ground.
void main() {
  test('深色和亮色是两套不同的配色，而不是同一个', () {
    expect(PupuColors.dark.surface, isNot(PupuColors.light.surface));
    expect(PupuColors.dark.text, isNot(PupuColors.light.text));
  });

  test('深色的底比亮色的底暗，文字比底亮', () {
    // Every dark layer must be darker than the light counterpart.
    expect(
      PupuColors.dark.surface.computeLuminance(),
      lessThan(PupuColors.light.surface.computeLuminance()),
    );
    expect(
      PupuColors.dark.canvas.computeLuminance(),
      lessThan(PupuColors.light.canvas.computeLuminance()),
    );
    expect(
      PupuColors.dark.sidebar.computeLuminance(),
      lessThan(PupuColors.light.sidebar.computeLuminance()),
    );

    // Text must be lighter than its ground.
    expect(
      PupuColors.dark.text.computeLuminance(),
      greaterThan(PupuColors.dark.surface.computeLuminance()),
    );
    expect(
      PupuColors.dark.text.computeLuminance(),
      greaterThan(PupuColors.dark.canvas.computeLuminance()),
    );
  });

  test('深色下的正文和次要文字都还读得清', () {
    // WCAG contrast: 4.5:1 for body, 3:1 for secondary text.
    double contrast(Color a, Color b) {
      final la = a.computeLuminance();
      final lb = b.computeLuminance();
      final lighter = la > lb ? la : lb;
      final darker = la > lb ? lb : la;
      return (lighter + 0.05) / (darker + 0.05);
    }

    for (final colors in [
      PupuColors.light,
      PupuColors.dark,
    ]) {
      for (final background in [
        colors.surface,
        colors.canvas,
        colors.sidebar,
        colors.panel,
      ]) {
        expect(
          contrast(colors.text, background),
          greaterThanOrEqualTo(4.5),
          reason: '正文压在 $background 上对比度不够',
        );
        expect(
          contrast(colors.secondary, background),
          greaterThanOrEqualTo(3.0),
          reason: '次要文字压在 $background 上对比度不够',
        );
      }
    }
  });

  test('语义色在两种外观下都可以辨认', () {
    for (final colors in [
      PupuColors.light,
      PupuColors.dark,
    ]) {
      // Error and success are the only coloured pairs; they must stand out on both grounds.
      for (final background in [colors.surface, colors.panel]) {
        double contrast(Color a, Color b) {
          final la = a.computeLuminance();
          final lb = b.computeLuminance();
          final lighter = la > lb ? la : lb;
          final darker = la > lb ? lb : la;
          return (lighter + 0.05) / (darker + 0.05);
        }

        expect(
          contrast(colors.error, background),
          greaterThanOrEqualTo(3.0),
          reason: '错误色压在 $background 上不够醒目',
        );
        expect(
          contrast(colors.success, background),
          greaterThanOrEqualTo(3.0),
          reason: '成功色压在 $background 上不够醒目',
        );
      }
    }
  });

  test('压在强调色上的图标在两种外观下都看得见', () {
    for (final colors in [
      PupuColors.light,
      PupuColors.dark,
    ]) {
      final la = colors.onAccent.computeLuminance();
      final lb = colors.accent.computeLuminance();
      final lighter = la > lb ? la : lb;
      final darker = la > lb ? lb : la;
      expect(
        (lighter + 0.05) / (darker + 0.05),
        greaterThanOrEqualTo(4.5),
        reason: '强调色上的前景对比度不够',
      );
    }
  });

  testWidgets('系统切到深色时，界面取到的是深色那一套', (tester) async {
    // Only the per-theme lookup path: same widget, different values in light and dark.
    // Following the system is asserted in main.dart below.
    late PupuColors seen;
    Widget probe(ThemeMode mode) => MaterialApp(
      theme: PupuTheme.light(),
      darkTheme: PupuTheme.dark(),
      themeMode: mode,
      home: Builder(
        builder: (context) {
          seen = PupuColors.of(context);
          return const SizedBox();
        },
      ),
    );

    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    await tester.pumpWidget(probe(ThemeMode.system));
    await tester.pumpAndSettle();
    expect(seen.surface, PupuColors.dark.surface);

    addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
  });

  test('应用本身跟随系统，而不是钉死在某一种外观上', () {
    // Source assertion on purpose: PupuApp drags the whole harness; this guards a
    // specific regression.
    //
    // Contract is now: follow the system by default, user can change in settings.
    // Guard both directions.
    final source = File('lib/main.dart').readAsStringSync();
    expect(source, contains('darkTheme: PupuTheme.dark()'));
    expect(source, contains('ThemeMode _themeMode = ThemeMode.system;'));
    expect(source, contains('themeMode: _themeMode,'));
    expect(source, isNot(contains('themeMode: ThemeMode.system')));
  });

  test('两种外观的字体样式只差颜色，字号和行高不变', () {
    // Dark must not change layout along with colours.
    expect(PupuType.hintFrom(PupuColors.light).fontSize, 12);
    expect(
      PupuType.hintFrom(PupuColors.dark).fontSize,
      PupuType.hintFrom(PupuColors.light).fontSize,
    );
    expect(
      PupuType.bodyFrom(PupuColors.dark).height,
      PupuType.bodyFrom(PupuColors.light).height,
    );
    expect(
      PupuType.chatFrom(PupuColors.dark).color,
      PupuColors.dark.text,
    );
  });
}
