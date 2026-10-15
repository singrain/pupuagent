import 'package:flutter/material.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/message_markdown.dart';

void main() {
  testWidgets('long code, tables and unfinished streamed markdown fit the card', (
    tester,
  ) async {
    for (final source in [
      '# 内容\n\n> 引用\n\n```text\n${'long_command_' * 40}\n```\n\n| 名称 | 状态 |\n| --- | --- |\n| 提醒 | 完成 |\n\n${'正文内容。' * 120}',
      '## 正在输出\n\n**尚未完成\n\n```dart\nfinal value =',
    ]) {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SizedBox(
              width: 312,
              height: 185,
              child: SingleChildScrollView(
                child: MessageMarkdown(data: source),
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      expect(tester.takeException(), isNull);
    }
  });
  testWidgets(
    'mouse selection copies across heading, paragraphs and list items',
    (tester) async {
      String? copied;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            copied = (call.arguments as Map)['text'] as String;
          }
          return null;
        },
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          null,
        ),
      );
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: SizedBox(
              width: 400,
              child: MessageMarkdown(
                data: '# Heading\n\nFirst paragraph.\n\nSecond paragraph.\n\n- Last item.',
              ),
            ),
          ),
        ),
      );
      final start =
          tester.getTopLeft(find.text('Heading')) + const Offset(0, 8);
      final end =
          tester.getBottomRight(find.text('Last item.')) - const Offset(1, 8);
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: start);
      await mouse.down(start);
      await mouse.moveTo(end);
      await mouse.up();
      await tester.pump();
      await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
      await tester.pump();
      expect(copied, contains('First paragraph.'));
      expect(copied, contains('Second paragraph.'));
      expect(copied, contains('Last item'));
      expect(tester.takeException(), isNull);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );
}
