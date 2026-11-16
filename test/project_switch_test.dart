import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/ui/pupu_ui.dart';

/// 切到一条「项目」会话，必须真的切过去。
///
/// 项目以前不是 `chat`，于是打开它时 `activate` 是 false：后端没把当前会话换过去，
/// 紧接着那次刷新读到还是旧的 activeId，就把选中状态拽回上一条。屏幕上是新会话的内容，
/// 脚下却已经是旧会话——输入框的草稿、下一句话发给谁，全跟着错。
class _ProjectHarness extends CompanionHarness {
  /// 记下「哪条会话被真正激活过」。空的就说明这次切换没有落到后端。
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
    // 点一下宠物，把小窗的输入卡片打开，「展开窗口」在那里。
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

    // 内容也要跟着是这一条的：屏幕上那句只能来自项目会话。
    expect(find.text('去改玩法'), findsOneWidget);
    expect(find.text('你好'), findsNothing);
  });
}
