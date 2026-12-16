import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

// The user must see helpers: a line like triple-think's.
// This goes through real wiring: backend helper event -> PiHarness.onHelper -> UI row.
//

class _HelperHarness extends CompanionHarness {
  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
        CompanionSession(id: 'live', title: '默认会话', isDefault: true),
      ], 'live');

  @override
  Future<List<CompanionMessage>> openSession(String id, {bool activate = false}) async =>
      const [CompanionMessage('assistant', '前面的回答')];
}

Future<void> openChat(WidgetTester tester, CompanionHarness harness) async {
  tester.view.physicalSize = const Size(380, 524);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  const desktop = MethodChannel('pupu/desktop');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(desktop, (call) async {
        if (call.method == 'setExpanded') {
          tester.view.physicalSize = call.arguments == true
              ? const Size(1000, 720)
              : const Size(380, 524);
        }
        return null;
      });
  addTearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  // Enter the chat view: the list exists after the card opens; the status line is a row.
  final expand = find.byTooltip('展开窗口');
  if (expand.evaluate().isNotEmpty) {
    await tester.tap(expand);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
  }
}

void main() {
  testWidgets('派出分身时聊天里出现一行，回来之后收掉', (tester) async {
    final harness = _HelperHarness();
    await openChat(tester, harness);

    expect(find.textContaining('分身'), findsNothing, reason: '没派就没有这一行');

    // Backend: one dispatched.
    harness.onHelper?.call(['查这个仓库的鉴权实现']);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    final line = find.textContaining('分身 1 个');
    expect(line, findsOneWidget);
    expect(find.textContaining('查这个仓库的鉴权实现'), findsOneWidget,
        reason: '要说清在干什么，不能只报个数');

    // Backend: it returned.
    harness.onHelper?.call([]);
    await tester.pump();
    expect(find.textContaining('分身 1 个'), findsNothing, reason: '回来了就收掉');
  });

  testWidgets('同时派几个就说几个', (tester) async {
    final harness = _HelperHarness();
    await openChat(tester, harness);

    harness.onHelper?.call(['查鉴权', '查数据库']);
    await tester.pump();

    expect(find.textContaining('分身 2 个'), findsOneWidget);
  });
}
