import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/main.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/pupu/pupu_character.dart';

class WorkHarness extends PreviewHarness {
  Completer<CompanionReply> pending = Completer<CompanionReply>();
  @override
  Future<CompanionReply> respond(String message) => pending.future;
}

void main() {
  testWidgets('island work pose becomes a temporary check only on success', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    const channel = MethodChannel('pupu/desktop');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          channel,
          (call) async => call.method == 'getDisplaySettings'
              ? {'mode': 'island', 'barHeight': 24, 'notchWidth': 80}
              : null,
        );
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null),
    );
    final harness = WorkHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('island-header')));
    await tester.pump();
    await tester.enterText(find.byType(TextField), 'test only');
    await tester.tap(find.byTooltip('发送'));
    await tester.pump();
    expect(find.byKey(const ValueKey('pupu-working')), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsWidgets);
    harness.pending.complete(const CompanionReply('done', PupuMood.idle));
    await tester.pump();
    expect(find.byKey(const ValueKey('island-completed')), findsOneWidget);
    expect(find.byKey(const ValueKey('pupu-working')), findsNothing);
    // The mark waits for the user now: time passing must not clear it, and looking away
    // after a task finished used to leave no trace at all.
    await tester.pump(const Duration(seconds: 30));
    expect(find.byKey(const ValueKey('island-completed')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('island-header')));
    await tester.pump();
    expect(find.byKey(const ValueKey('island-completed')), findsNothing);
    // That same tap also toggles the card, so reopen it before typing the next message.
    await tester.tap(find.byKey(const ValueKey('island-header')));
    await tester.pump();
    harness.pending = Completer<CompanionReply>();
    await tester.enterText(find.byType(TextField), 'failed test');
    await tester.tap(find.byTooltip('发送'));
    await tester.pump();
    harness.pending.complete(
      const CompanionReply('not verified', PupuMood.listen, completed: false),
    );
    await tester.pump();
    expect(find.byKey(const ValueKey('island-completed')), findsNothing);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('work sprite is shared at all sizes and edge states', (
    tester,
  ) async {
    for (final side in [null, 'left', 'right']) {
      for (final size in [
        const Size(20, 20),
        const Size(64, 58),
        const Size(140, 126),
      ]) {
        await tester.pumpWidget(
          MaterialApp(
            home: Center(
              child: PupuCharacter(
                size: size,
                time: 1,
                mood: PupuMood.think,
                working: true,
                dockSide: side,
              ),
            ),
          ),
        );
        await tester.pump();
        expect(find.byKey(const ValueKey('pupu-working')), findsOneWidget);
        expect(tester.takeException(), isNull);
      }
    }
  });
}
