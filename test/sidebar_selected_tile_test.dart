import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/ui/pupu_ui.dart';

/// Selected sidebar row: selected background and title come from the same palette, never hard-coded.
///
/// Real history: dark once had white-on-light text because the background was fixed
/// at 0xFFE9EDF1. Only drawn colours reveal that.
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

      // The actual background of the selected row.
      final tile = tester.widget<ListTile>(find.byType(ListTile));
      expect(tile.selectedTileColor, isNotNull);

      // The actual drawn title colour.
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
    // Guard that hard-coded 0xFFE9EDF1: far brighter than any dark layer.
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
    // Selected is staying on a row, hover is the mouse passing over — they must not look the same.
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
