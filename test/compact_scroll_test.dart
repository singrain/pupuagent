import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

void main() {
  const desktop = MethodChannel('pupu/desktop');
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });

  ScrollPosition compactPosition(WidgetTester tester) => tester
      .state<ScrollableState>(
        find.descendant(
          of: find.byKey(const ValueKey('compact-body')),
          matching: find.byType(Scrollable),
        ).first,
      )
      .position;

  testWidgets(
    'the compact card follows a streaming reply, and stops once the reader scrolls up',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final harness = _StreamingHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.enterText(find.byType(TextField), 'hi');
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();

      final position = compactPosition(tester);
      for (var line = 0; line < 40; line++) {
        harness.onPartial?.call('第 $line 行：把小窗撑出滚动条。\n');
      }
      await tester.pump();
      await tester.pump();
      expect(
        position.maxScrollExtent,
        greaterThan(0),
        reason: 'the streamed text has to overflow the compact card',
      );
      expect(
        position.pixels,
        position.maxScrollExtent,
        reason: 'streaming must follow the newest line in the compact window',
      );

      // A reader who scrolled up keeps their place: new text must not yank
      // them back to the bottom.
      position.jumpTo(0);
      await tester.pump();
      harness.onPartial?.call('再补一行。\n');
      await tester.pump();
      await tester.pump();
      expect(position.pixels, 0);

      // Real PI ends every assistant segment with message_end; that must respect
      // the same follow state, otherwise the reader is yanked back mid-reply.
      harness.onAssistantMessage?.call('这一段结束。');
      await tester.pump();
      await tester.pump();
      expect(
        position.pixels,
        0,
        reason: 'message_end must not force the compact card to the bottom',
      );

      // While still following, a completed segment keeps following.
      position.jumpTo(position.maxScrollExtent);
      await tester.pump();
      harness.onAssistantMessage?.call('又一段结束。');
      await tester.pump();
      await tester.pump();
      expect(position.pixels, position.maxScrollExtent);

      harness.response.complete(const CompanionReply('结束啦', PupuMood.idle));
      await tester.pump();
      await tester.pump();
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
}

class _StreamingHarness extends CompanionHarness {
  final response = Completer<CompanionReply>();

  @override
  Future<CompanionReply> respond(String message) => response.future;
}
