import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// The interface notices session changes by itself.
///
/// Work finished elsewhere writes a turn while nothing is running locally.
/// Without polling the user would only see it next time they speak.
class _WatchingHarness extends CompanionHarness {
  String revision = '100:1';
  int opens = 0;
  int activated = 0;

  void deliver() {
    revision = '300:3';
    messages = [
      ...messages,
      const CompanionMessage('assistant', '昨天我们一起画了猫', id: 'dream'),
    ];
    onDream!('live');
  }

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    if (activate) activated++;
    return messages;
  }

  List<CompanionMessage> messages = const [
    CompanionMessage('user', '早', id: 'm1'),
  ];

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
  ], 'live');

  @override
  Future<String?> sessionRevision(String id) async => revision;

  @override
  Future<CompanionHistoryPage> openSessionWindow(
    String id, {
    bool activate = false,
    int limit = 300,
    int offset = 0,
  }) async {
    opens++;
    if (activate) activated++;
    return CompanionHistoryPage(
      messages: messages,
      total: messages.length,
      revision: revision,
    );
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<void> pumpApp(
    WidgetTester tester,
    CompanionHarness harness, {
    String mode = 'desktop',
    List<String>? calls,
  }) async {
    tester.view.physicalSize = mode == 'expanded'
        ? const Size(1120, 800)
        : const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          calls?.add(call.method);
          if (call.method == 'getDisplaySettings') {
            return {
              'mode': mode,
              'expanded': mode == 'expanded',
              'barHeight': 24,
              'notchWidth': 0,
              'topInset': 0,
            };
          }
          return null;
        });
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null);
    });
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
  }

  testWidgets('a quiet session is not re-read for nothing', (tester) async {
    final harness = _WatchingHarness();
    await pumpApp(tester, harness);
    final opens = harness.opens;
    // Polls every 3s, but an unchanged revision must not re-read the session.
    await tester.pump(const Duration(seconds: 3));
    await tester.pump();
    await tester.pump(const Duration(seconds: 3));
    await tester.pump();
    expect(harness.opens, opens);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('words written by anyone else show up on their own', (
    tester,
  ) async {
    final harness = _WatchingHarness();
    await pumpApp(tester, harness);
    await tester.pump(const Duration(seconds: 3));
    await tester.pump();
    final opens = harness.opens;
    // Another head just wrote a turn into this session.
    harness.revision = '200:2';
    harness.messages = const [
      CompanionMessage('user', '早', id: 'm1'),
      CompanionMessage('assistant', '那件做完了', id: 'm2'),
    ];
    await tester.pump(const Duration(seconds: 3));
    await tester.pump();
    expect(harness.opens, greaterThan(opens));
    await tester.pumpWidget(const SizedBox());
  });

  for (final mode in ['desktop', 'island', 'expanded']) {
    testWidgets('dream opens as an ordinary message in $mode', (tester) async {
      final harness = _WatchingHarness();
      final calls = <String>[];
      await pumpApp(tester, harness, mode: mode, calls: calls);
      final before = harness.activated;
      calls.clear();
      harness.deliver();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      if (mode == 'island') {
        expect(find.byKey(const ValueKey('island-dream')), findsOneWidget);
        expect(harness.activated, before);
        expect(calls, isNot(contains('prepareChat')));
        await tester.pump(const Duration(seconds: 4));
        expect(harness.activated, before);
        await tester.tap(find.byKey(const ValueKey('island-header')));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(find.byKey(const ValueKey('island-dream')), findsNothing);
      }
      expect(harness.activated, before + 1);
      expect(
        find.textContaining('昨天我们一起画了猫', findRichText: true),
        findsWidgets,
      );
      expect(calls, isNot(contains('showNotification')));
      expect(
        calls.where((m) => m == 'prepareChat').length,
        mode == 'expanded' ? 0 : 1,
      );
      await tester.pumpWidget(const SizedBox());
    });
  }

  testWidgets('the first poll compares against the loaded window', (
    tester,
  ) async {
    final harness = _WatchingHarness();
    await pumpApp(tester, harness, mode: 'expanded');
    final before = harness.opens;
    harness.revision = '100:9';
    await tester.pump(const Duration(seconds: 3));
    await tester.pump();
    expect(harness.opens, greaterThan(before));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('dream does not replace a draft', (tester) async {
    final harness = _WatchingHarness();
    await pumpApp(tester, harness, mode: 'expanded');
    final input = find.byType(EditableText).last;
    await tester.enterText(input, '还没写完');
    final before = harness.activated;
    harness.deliver();
    await tester.pump();
    await tester.pump(const Duration(seconds: 4));
    expect(harness.activated, before);
    expect(find.text('还没写完'), findsOneWidget);
    await tester.tap(find.text('当前会话').first);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(harness.activated, before + 1);
    expect(find.text('还没写完'), findsOneWidget);
    expect(find.textContaining('昨天我们一起画了猫', findRichText: true), findsWidgets);
    await tester.pumpWidget(const SizedBox());
  });
}
