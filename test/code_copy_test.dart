import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/message_markdown.dart';

void main() {
  testWidgets('a fenced code block gets a copy button and inline code does not', (
    tester,
  ) async {
    final copied = <String>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            copied.add((call.arguments as Map)['text'] as String);
          }
          return null;
        });
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null);
    });

    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 320,
            child: MessageMarkdown(
              data: '前文\n\n```dart\nvoid main() {}\n```\n\n行内 `code` 结束',
            ),
          ),
        ),
      ),
    );

    // Only fenced blocks are built by the custom builder, so there is exactly one
    // button even though the message also contains inline code.
    expect(find.byTooltip('复制代码'), findsOneWidget);
    expect(find.textContaining('void main()'), findsOneWidget);

    await tester.tap(find.byTooltip('复制代码'));
    await tester.pump();
    expect(copied.length, 1, reason: 'tapping the button copies once');
    expect(copied.single.contains('void main() {}'), isTrue);
    expect(find.byTooltip('已复制'), findsOneWidget);

    // The confirmation is temporary and the button goes back to its normal state.
    await tester.pump(const Duration(milliseconds: 1300));
    expect(find.byTooltip('复制代码'), findsOneWidget);
    expect(find.byTooltip('已复制'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a message without a fenced block has no copy button', (
    tester,
  ) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 320,
            child: MessageMarkdown(data: '只有行内 `code` 和 **正文**'),
          ),
        ),
      ),
    );
    expect(find.byTooltip('复制代码'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  // The horizontal scrollbar is at the code block's right edge: a flush button would steal drags.
  testWidgets('the copy button keeps clear of the scroll edge', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 320,
            child: MessageMarkdown(data: '```dart\nvoid main() {}\n```'),
          ),
        ),
      ),
    );
    final slot = tester.widget<Positioned>(
      find
          .ancestor(
            of: find.byTooltip('复制代码'),
            matching: find.byType(Positioned),
          )
          .first,
    );
    expect(slot.right, greaterThanOrEqualTo(12));
    expect(tester.takeException(), isNull);
  });
}
