import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/message_markdown.dart';

Future<void> _selectPart(WidgetTester tester, Finder text) async {
  final rect = tester.getRect(text);
  await tester.dragFrom(
    Offset(rect.left + 4, rect.center.dy),
    Offset(rect.width * 0.6, 0),
    kind: PointerDeviceKind.mouse,
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('selecting text offers 引用 and reports the selected text', (
    tester,
  ) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    String? quoted;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 420,
            child: MessageMarkdown(
              data: '这是一段可以被选中的普通文字，用来验证引用按钮会出现并且能拿到选中的内容。',
              onQuote: (text) => quoted = text,
            ),
          ),
        ),
      ),
    );

    expect(find.text('引用'), findsNothing);

    await _selectPart(tester, find.textContaining('这是一段可以被选中'));

    expect(find.text('引用'), findsOneWidget, reason: '选区旁要出现引用按钮');

    await tester.tap(find.text('引用'));
    await tester.pumpAndSettle();

    expect(quoted, isNotNull);
    expect(quoted!.trim(), isNotEmpty);
    expect(
      '这是一段可以被选中的普通文字，用来验证引用按钮会出现并且能拿到选中的内容。'.contains(
        quoted!.trim(),
      ),
      isTrue,
      reason: '回传的必须是原文里的一段',
    );
    expect(find.text('引用'), findsNothing, reason: '引用后按钮要收起');

    debugDefaultTargetPlatformOverride = null;
  });

  testWidgets('without onQuote no affordance appears', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;

    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 420,
            child: MessageMarkdown(data: '只读的消息，不支持引用。'),
          ),
        ),
      ),
    );

    await _selectPart(tester, find.textContaining('只读的消息'));
    expect(find.text('引用'), findsNothing);

    debugDefaultTargetPlatformOverride = null;
  });
}
