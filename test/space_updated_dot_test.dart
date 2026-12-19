import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

class _SpaceNoticeHarness extends PreviewHarness {
  int spaceCalls = 0;
  bool updated = false;

  @override
  Future<List<CompanionSpace>> listSpaces() async {
    spaceCalls += 1;
    return [
      CompanionSpace(
        id: 'daily',
        title: '每日看板',
        path: '/tmp/daily',
        pinned: true,
        updated: updated,
      ),
    ];
  }
}

void main() {
  testWidgets('scheduled task notice refreshes the space dot automatically', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1000, 720);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    const desktop = MethodChannel('pupu/desktop');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'getDisplaySettings') {
            return {'expanded': true, 'shortcut': 'control', 'longPress': true};
          }
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null),
    );

    final harness = _SpaceNoticeHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    expect(find.text('每日看板'), findsOneWidget);
    expect(find.byKey(const ValueKey('space-updated-dot-daily')), findsNothing);

    final before = harness.spaceCalls;
    harness.updated = true;
    harness.onNotice?.call(
      const CompanionNotice(
        id: 'daily-refresh-done',
        title: '每日看板已刷新',
        text: '已刷新：邵阳市、深圳、广州',
        kind: 'task',
        completed: true,
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));

    expect(harness.spaceCalls, greaterThan(before));
    expect(
      find.byKey(const ValueKey('space-updated-dot-daily')),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
