import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/message_markdown.dart';

Future<void> _select(WidgetTester tester, Finder text) async {
  final rect = tester.getRect(text);
  await tester.dragFrom(
    Offset(rect.left + 4, rect.center.dy),
    Offset(rect.width * 0.6, 0),
    kind: PointerDeviceKind.mouse,
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('quote on the last line stays clickable in an unbounded scroll', (
    tester,
  ) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;

    String? quoted;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: MessageMarkdown(
              data: 'A short message with selectable text.',
              onQuote: (value) => quoted = value,
            ),
          ),
        ),
      ),
    );

    await _select(tester, find.text('A short message with selectable text.'));
    expect(find.text('引用'), findsOneWidget);

    // Real hit test: the tap has to land on the affordance. A button painted
    // outside its parent looks identical on screen and silently misses.
    await tester.tap(find.text('引用'));
    await tester.pumpAndSettle();
    expect(quoted, isNotNull);

    debugDefaultTargetPlatformOverride = null;
  });

  testWidgets('quote works at the end of a reverse scrolling message list', (
    tester,
  ) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;

    String? quoted;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ListView(
            reverse: true,
            children: [
              MessageMarkdown(
                data: 'last line quote me',
                onQuote: (value) => quoted = value,
              ),
              const SizedBox(height: 600),
            ],
          ),
        ),
      ),
    );

    await _select(tester, find.text('last line quote me'));
    expect(find.text('引用'), findsOneWidget);

    await tester.tap(find.text('引用'));
    await tester.pumpAndSettle();
    expect(quoted, isNotNull);

    debugDefaultTargetPlatformOverride = null;
  });
}
