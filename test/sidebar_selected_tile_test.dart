import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/ui/pupu_ui.dart';

/// 侧栏当前会话那一行：选中底色和标题必须是同一套配色里的两个值，不能被写死。
///
/// 这条测试是有来历的：深色下曾经是白底压浅字，标题整个看不见——因为选中底色
/// 硬编码成亮色的 0xFFE9EDF1。只看常量发现不了，得看真正画出来的颜色。
void main() {
  Future<void> pumpTile(
    WidgetTester tester,
    ThemeData theme, {
    required bool selected,
  }) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: theme,
        home: Scaffold(
          body: Builder(
            builder: (context) => PupuNavigationTile(
              selected: selected,
              leading: const Icon(Icons.chat),
              title: const Text(
                '默认会话',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w400),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  double contrast(Color a, Color b) {
    final la = a.computeLuminance();
    final lb = b.computeLuminance();
    final lighter = la > lb ? la : lb;
    final darker = la > lb ? lb : la;
    return (lighter + 0.05) / (darker + 0.05);
  }

  for (final entry in {
    '亮色': PupuTheme.light(),
    '深色': PupuTheme.dark(),
  }.entries) {
    testWidgets('${entry.key}下选中的会话行，标题压在自己的底色上读得清', (
      tester,
    ) async {
      await pumpTile(tester, entry.value, selected: true);

      // 选中行实际用的底色。
      final tile = tester.widget<ListTile>(find.byType(ListTile));
      expect(tile.selectedTileColor, isNotNull);

      // 标题真正画出来的颜色。
      final title = tester.widget<RichText>(
        find.descendant(
          of: find.text('默认会话'),
          matching: find.byType(RichText),
        ),
      );
      final titleColor = title.text.style?.color;

      expect(titleColor, isNotNull, reason: '标题没有拿到颜色');
      expect(
        contrast(titleColor!, tile.selectedTileColor!),
        greaterThanOrEqualTo(4.5),
        reason: '${entry.key}下选中行的标题读不清',
      );
    });
  }

  testWidgets('深色下选中的行不能是亮色底', (tester) async {
    // 这条专门盯住那个写死的 0xFFE9EDF1：它比深色主题的任何一层都亮得多。
    await pumpTile(tester, PupuTheme.dark(), selected: true);
    final tile = tester.widget<ListTile>(find.byType(ListTile));
    final color = tile.selectedTileColor!;

    expect(
      color.computeLuminance(),
      lessThan(PupuColors.dark.text.computeLuminance()),
      reason: '选中底色比正文还亮，说明没跟着主题走',
    );
    expect(color, isNot(const Color(0xFFE9EDF1)));
  });

  testWidgets('两种外观下选中态都和悬停态分得开', (tester) async {
    // 选中是「停在这一行」，悬停是「鼠标划过」，两件事不该看起来一样。
    for (final theme in [PupuTheme.light(), PupuTheme.dark()]) {
      await pumpTile(tester, theme, selected: true);
      final tile = tester.widget<ListTile>(find.byType(ListTile));
      expect(
        tile.selectedTileColor,
        isNot(tile.hoverColor),
        reason: '选中和悬停用了同一个颜色',
      );
    }
  });
}
