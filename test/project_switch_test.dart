import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/ui/pupu_ui.dart';

/// Switching to a project session must really switch.
///
/// Projects used to not be chat, so activate was false and the next refresh dragged
/// the selection back.
/// Draft and next-message target all followed the wrong session.
class _ProjectHarness extends CompanionHarness {
  /// Record which sessions were really activated; empty means the switch never reached the backend.
  final activated = <String>[];

  String activeId = 'main';

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'main', title: '主对话', isDefault: true),
    CompanionSession(id: 'proj', title: '打水漂小游戏', kind: 'project'),
  ], activeId);

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    if (activate) {
      activeId = id;
      activated.add(id);
    }
    return [
      CompanionMessage(
        'user',
        id == 'proj' ? '去改玩法' : '你好',
        id: id == 'proj' ? 'm-proj' : 'm-main',
      ),
    ];
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  late _ProjectHarness harness;

  Future<void> pumpApp(WidgetTester tester) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'setMode' || call.method == 'setRegions') {
            tester.view.physicalSize = const Size(1280, 900);
          }
          return null;
        });
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    // Click the pet to open the small input card where Expand lives.
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
  }

  setUp(() => harness = _ProjectHarness());

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });

  testWidgets('tapping a project conversation really opens it', (tester) async {
    await pumpApp(tester);
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await tester.tap(find.text('打水漂小游戏'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(
      harness.activated,
      contains('proj'),
      reason: '项目也是真在看的会话，打开它就是看过了，得让后端把当前会话换过去',
    );
    expect(harness.activeId, 'proj');
  });

  testWidgets('the project row stays the selected one after the refresh', (
    tester,
  ) async {
    await pumpApp(tester);
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await tester.tap(find.text('打水漂小游戏'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    final row = tester.widget<PupuNavigationTile>(
      find.ancestor(
        of: find.text('打水漂小游戏'),
        matching: find.byType(PupuNavigationTile),
      ),
    );
    expect(
      row.selected,
      isTrue,
      reason: '刷新回来不能把选中行拽回上一条会话',
    );

    // Content must be this one's: the shown sentence comes only from the project session.
    expect(find.text('去改玩法'), findsOneWidget);
    expect(find.text('你好'), findsNothing);
  });
}
