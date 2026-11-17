import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// 后端那边的会话变了，界面自己发现。
///
/// 我另一头（派出去的活、定时任务）干完会往会话里写一轮，那时候界面上没有任何
/// 请求在跑。没有主动发现的路，人就得等到下次自己说话才看得见——看上去就像
/// 「做完了没人告诉你」。
class _WatchingHarness extends CompanionHarness {
  int revision = 1;
  int opens = 0;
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
  Future<int?> sessionRevision(String id) async => revision;

  @override
  Future<CompanionHistoryPage> openSessionWindow(
    String id, {
    bool activate = false,
    int limit = 300,
    int offset = 0,
  }) async {
    opens++;
    return CompanionHistoryPage(messages: messages, total: messages.length);
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<void> pumpApp(WidgetTester tester, CompanionHarness harness) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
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
    // 三秒一查，但修订号没动就不该重读整段会话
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
    // 另一头刚往这个会话里写了一轮
    harness.revision = 2;
    harness.messages = const [
      CompanionMessage('user', '早', id: 'm1'),
      CompanionMessage('assistant', '那件做完了', id: 'm2'),
    ];
    await tester.pump(const Duration(seconds: 3));
    await tester.pump();
    expect(harness.opens, greaterThan(opens));
    await tester.pumpWidget(const SizedBox());
  });
}
