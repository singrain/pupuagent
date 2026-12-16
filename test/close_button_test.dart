import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// Minimal harness: only what X asks and answers; no real chat needed.
class _QuietHarness extends CompanionHarness {
  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('嗯', PupuMood.idle);

  @override
  Future<CompanionHistory> listSessions() async =>
      const CompanionHistory([], null);

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => [];
}

void main() {
  const desktop = MethodChannel('pupu/desktop');
  const codec = StandardMethodCodec();

  late List<MethodCall> native;

  Future<void> pumpApp(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1280, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    native = [];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          native.add(call);
          if (call.method == 'getCloseAction') return '';
          if (call.method == 'setCloseAction') return call.arguments as String;
          return null;
        });
    await tester.pumpWidget(PupuApp(harness: _QuietHarness()));
    await tester.pump();
  }

  /// Native pressed X: it doesn't know what to do and hands the question here.
  Future<void> pressClose(WidgetTester tester) async {
    await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
      'pupu/desktop',
      codec.encodeMethodCall(const MethodCall('closeRequested')),
      (_) {},
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
  }

  List<String> decisions() => [
    for (final call in native)
      if (call.method == 'resolveClose') '${call.arguments}',
  ];

  testWidgets('the first close asks, and the answer goes back', (tester) async {
    await pumpApp(tester);

    await pressClose(tester);
    expect(find.text('要收起，还是关掉？'), findsOneWidget);

    await tester.tap(find.text('收起'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(decisions(), ['collapse'], reason: '收起就是原来的行为');
    expect(find.text('要收起，还是关掉？'), findsNothing);
  });

  testWidgets('closing keeps only the Dock icon', (tester) async {
    await pumpApp(tester);

    await pressClose(tester);
    await tester.tap(find.text('关闭'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(decisions(), ['close']);
  });

  testWidgets('cancelling records nothing so the next close asks again', (
    tester,
  ) async {
    await pumpApp(tester);

    await pressClose(tester);
    await tester.tap(find.text('取消'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(decisions(), ['cancel'], reason: '取消要告诉原生别记，也别动窗口');

    await pressClose(tester);
    expect(
      find.text('要收起，还是关掉？'),
      findsOneWidget,
      reason: '没选过，下次还问',
    );
  });
}
