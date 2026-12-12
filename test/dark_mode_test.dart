import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/ui/pupu_ui.dart';

/// 深色模式不是「把亮色反相」，所以这里不比对色值，而是核对几件能说明问题的性质：
/// 两套配色确实不同、深色确实比亮色暗、文字和它所在的底之间读得清。
void main() {
  test('深色和亮色是两套不同的配色，而不是同一个', () {
    expect(PupuColors.dark.surface, isNot(PupuColors.light.surface));
    expect(PupuColors.dark.text, isNot(PupuColors.light.text));
  });

  test('深色的底比亮色的底暗，文字比底亮', () {
    // 深色的几层底都要比亮色对应那层暗，否则「深色」名不副实。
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

    // 文字反过来要比底亮——深底深字等于看不见。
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
    // 用 WCAG 的相对亮度比来算对比度：正文要 4.5:1，次要文字放宽到 3:1。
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
      // 错误和成功是仅有的两种彩度色，两个底上都要和背景分得开。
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
    // 只验证「按当前主题取色」这条路是通的：同一个 widget 在亮色下和深色下
    // 取到的必须是不同的值。真正决定跟不跟随系统的是 main.dart 里的
    // themeMode，那一条由下面的源码断言兜住——两条合起来才是完整的。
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
    // 这条用源码断言是有意的：PupuApp 要拖起整个 harness 才能挂起来，
    // 而这里要防的是一个非常具体的回归。
    //
    // 契约已经变成“默认跟随系统，但用户可以在设置页改”。要防的
    // 不再是一行常量，而是两个方向：默认值被改成钉死浅色/深色，
    // 或者 themeMode 又写回常量、让设置页那个选择成了摆设。
    final source = File('lib/main.dart').readAsStringSync();
    expect(source, contains('darkTheme: PupuTheme.dark()'));
    expect(source, contains('ThemeMode _themeMode = ThemeMode.system;'));
    expect(source, contains('themeMode: _themeMode,'));
    expect(source, isNot(contains('themeMode: ThemeMode.system')));
  });

  test('两种外观的字体样式只差颜色，字号和行高不变', () {
    // 深色下不该因为换色而顺带换了排版。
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
