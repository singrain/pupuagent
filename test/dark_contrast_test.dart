import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/ui/pupu_ui.dart';

/// Lay out the main widgets in dark mode and check none is light-on-dark (or vice versa).
///
/// Asserts built colours change with theme and text reads on its ground, not constants.
void main() {
  Future<void> pumpIn(WidgetTester tester, ThemeData theme) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: theme,
        home: Scaffold(
          body: Builder(
            builder: (context) => Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('标题', style: PupuType.title(context)),
                Text('正文内容', style: PupuType.body(context)),
                Text('提示文字', style: PupuType.hint(context)),
                PupuPanel(
                  child: Text('面板里的内容', style: PupuType.body(context)),
                ),
                FilledButton(onPressed: () {}, child: const Text('主要操作')),
                OutlinedButton(onPressed: () {}, child: const Text('次要操作')),
                const TextField(decoration: InputDecoration(hintText: '说点什么')),
                const Divider(),
                const Switch(value: true, onChanged: null),
              ],
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('换成深色后，文字确实变亮了', (tester) async {
    Color? bodyColor() => tester
        .widget<RichText>(
          find.descendant(
            of: find.text('正文内容'),
            matching: find.byType(RichText),
          ),
        )
        .text
        .style
        ?.color;

    await pumpIn(tester, PupuTheme.light());
    final lightText = bodyColor();

    await pumpIn(tester, PupuTheme.dark());
    final darkText = bodyColor();

    // Same text must be lighter in dark — otherwise it doesn't follow the theme.
    expect(lightText, isNotNull);
    expect(darkText, isNotNull);
    expect(
      darkText!.computeLuminance(),
      greaterThan(lightText!.computeLuminance()),
    );
  });

  testWidgets('深色下所有文字都压在自己的底上读得清', (tester) async {
    await pumpIn(tester, PupuTheme.dark());

    for (final element in find.byType(RichText).evaluate()) {
      final rich = element.widget as RichText;
      final textColor = rich.text.style?.color;
      if (textColor == null || textColor.a == 0) continue;

      // Walk up to the first ancestor with a solid background.
      Color? background;
      element.visitAncestorElements((ancestor) {
        final widget = ancestor.widget;
        if (widget is Material && widget.color != null) {
          background = widget.color;
          return false;
        }
        if (widget is ColoredBox) {
          background = widget.color;
          return false;
        }
        return true;
      });
      background ??= PupuColors.dark.surface;

      final a = textColor.computeLuminance();
      final b = background!.computeLuminance();
      final lighter = a > b ? a : b;
      final darker = a > b ? b : a;
      final ratio = (lighter + 0.05) / (darker + 0.05);

      expect(
        ratio,
        greaterThanOrEqualTo(2.0),
        reason: '有一段文字（$textColor）压在 $background 上看不清',
      );
    }
  });

  testWidgets('切主题不会改变布局尺寸', (tester) async {
    // Dark should change colours only; sizes changing means layout mixed in.
    await pumpIn(tester, PupuTheme.light());
    final lightSizes = {
      for (final text in ['标题', '正文内容', '提示文字'])
        text: tester.getSize(find.text(text)),
    };

    await pumpIn(tester, PupuTheme.dark());
    for (final entry in lightSizes.entries) {
      expect(
        tester.getSize(find.text(entry.key)),
        entry.value,
        reason: '${entry.key} 在深色下尺寸变了',
      );
    }
  });
}
